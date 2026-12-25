import { EventEmitter } from 'node:events'
import type * as ChildProcess from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AndroidBootOwnership } from './android-boot-ownership'
import { EmulatorBridge } from '../emulator-bridge'
import { AndroidEmulatorBackend } from '../backends/android-emulator-backend'

type Instance = { serial: string; avd: string; transport: number; booted: boolean }

/** The host: emulators adb lists, and the processes Orca spawned. */
const host = vi.hoisted(() => ({
  instances: new Array<Instance>(),
  launched: (_child: EventEmitter): void => {},
  nextTransport: 1
}))

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  spawn: () => {
    const child = Object.assign(new EventEmitter(), { unref: () => {} })
    host.launched(child)
    return child
  }
}))

function start(avd: string, booted = true, serial = 'emulator-5554'): Instance {
  const instance = { serial, avd, transport: host.nextTransport++, booted }
  host.instances.push(instance)
  return instance
}

const powerOff = (serial: string): void => {
  host.instances = host.instances.filter((instance) => instance.serial !== serial)
}

async function runner(_program: string, args: readonly string[]) {
  const reply = (stdout: string) => ({ code: 0, stdout, stderr: '' })
  if (args[0] === '-list-avds') {
    return reply('Pixel\nTablet\n')
  }
  if (args[0] === 'devices') {
    return reply(
      host.instances
        .map((each) => `${each.serial} device transport_id:${each.transport}`)
        .join('\n')
    )
  }
  const instance = host.instances.find((each) => each.serial === args[1])
  if (args.includes('kill')) {
    powerOff(args[1])
  }
  return reply(args.includes('name') ? `${instance?.avd}\nOK` : instance?.booted ? '1' : '0')
}

const backend = (bootTimeoutMs = 5_000): AndroidEmulatorBackend =>
  new AndroidEmulatorBackend({
    runner,
    sdk: { sdkRoot: '/sdk', adb: 'adb', emulator: 'emulator' },
    sleep: async () => {},
    bootTimeoutMs
  })

const closePane = (android: AndroidEmulatorBackend): Promise<void> =>
  android.shutdownDevice('emulator-5554', { onlyIfBootedByOrca: true })

describe('which Android emulators Orca powers off', () => {
  let child = new EventEmitter()
  beforeEach(() => {
    host.instances = []
    host.launched = (launched) => {
      child = launched
      start('Pixel')
    }
  })

  it('powers off an emulator it booted', async () => {
    const android = backend()
    await android.ensureBooted('Pixel')
    await closePane(android)
    expect(host.instances).toEqual([])
  })

  it.each(['Tablet', 'Pixel'])(
    "leaves the user's %s running after it takes over the serial of one Orca booted",
    async (avd) => {
      const android = backend()
      await android.ensureBooted('Pixel')
      powerOff('emulator-5554')
      child.emit('exit', 0, null)
      start(avd)
      await android.ensureBooted(avd)
      await closePane(android)
      await android.shutdownDevicesBootedByOrca()
      expect(host.instances).toMatchObject([{ avd }])
    }
  )

  it("leaves the user's emulator running when Orca's own launch lost the AVD lock to it", async () => {
    host.launched = (launched) => {
      start('Pixel')
      queueMicrotask(() => launched.emit('exit', 1, null))
    }
    const android = backend()
    await android.ensureBooted('Pixel')
    await closePane(android)
    expect(host.instances).toMatchObject([{ avd: 'Pixel' }])
  })

  it('powers off an emulator it launched that outlasted the boot timeout', async () => {
    host.launched = () => void start('Pixel', false)
    const android = backend(20)
    await expect(android.ensureBooted('Pixel')).rejects.toThrow('did not finish booting in time')
    await android.ensureBooted('Pixel')
    await closePane(android)
    expect(host.instances).toEqual([])
  })

  it('powers off at quit an emulator whose session already ended', async () => {
    const android = backend()
    await android.ensureBooted('Pixel')
    start('Tablet', true, 'emulator-5556')
    await android.shutdownDevicesBootedByOrca()
    expect(host.instances).toMatchObject([{ avd: 'Tablet' }])
  })

  it('leaves a second instance of the same AVD running across managed quit and serial reuse', async () => {
    const android = backend()
    await android.ensureBooted('Pixel')
    const other = start('Pixel', true, 'emulator-5556')
    const bridge = new EmulatorBridge()
    bridge.listBackends().splice(0, bridge.listBackends().length, android)
    for (const { serial } of host.instances) {
      bridge.registerActiveEmulator(
        serial,
        { deviceUdid: serial, wsUrl: '', streamUrl: '' },
        { managed: true, backend: 'android' }
      )
    }
    await bridge.destroyAllSessions()
    expect(host.instances).toEqual([other])
    child.emit('exit', 0, null)
    const replacement = start('Pixel')
    await android.shutdownDevicesBootedByOrca()
    await closePane(android)
    expect(host.instances).toEqual([other, replacement])
  })

  it('powers off its live emulator after an adb restart renumbered every connection', async () => {
    const android = backend()
    await android.ensureBooted('Pixel')
    const other = start('Pixel', true, 'emulator-5556')
    for (const instance of host.instances) {
      instance.transport = host.nextTransport++
    }
    await android.shutdownDevicesBootedByOrca()
    expect(host.instances).toEqual([other])
  })

  it('powers off only its own live emulator when no emulator answers its name query', async () => {
    const own = { serial: 'emulator-5554', state: 'device', isEmulator: true }
    const sdk = { sdkRoot: '/sdk', adb: 'adb', emulator: 'emulator' }
    const unnamed: typeof runner = async (program, args) => {
      const result = await runner(program, args)
      return args.includes('name') ? { code: 1, stdout: '', stderr: '' } : result
    }
    for (const quit of [false, true]) {
      host.instances = []
      start('Pixel')
      const other = start('Tablet', true, 'emulator-5556')
      const ownership = new AndroidBootOwnership()
      ownership.record('Pixel', () => 'running').connectedAs(own)
      ownership.record('Tablet', () => 'running')
      if (quit) {
        await ownership.powerOffOwned(unnamed, () => sdk)
      } else {
        for (const serial of [other.serial, own.serial]) {
          await ownership.powerOff(unnamed, sdk, serial, { onlyIfBootedByOrca: true })
        }
      }
      expect(host.instances).toEqual([other])
    }
  })

  it('requires fresh successful inventory after a partial adb failure', async () => {
    const ownership = new AndroidBootOwnership()
    const serial = 'emulator-5554'
    const instance = start('Pixel')
    ownership
      .record('Pixel', () => 'exited')
      .connectedAs({
        serial,
        state: 'device',
        isEmulator: true,
        transportId: String(instance.transport)
      })
    const sdk = () => ({ sdkRoot: '/sdk', adb: 'adb', emulator: 'emulator' })
    for (const failure of ['devices', 'name']) {
      await ownership.powerOffOwned(async (program, args) => {
        const result = await runner(program, args)
        return args.includes(failure) ? { ...result, code: 1 } : result
      }, sdk)
      expect(host.instances).toEqual([instance])
    }
    await ownership.powerOffOwned(runner, sdk)
    expect(host.instances).toEqual([])
  })
})
