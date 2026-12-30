import { runProcess } from '@orca/process-host'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

const USAGE = 'pnpm android:check <avd> [--seconds 600] -- <command> [args...]'
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const SHUTDOWN_GRACE_SECONDS = 30

function sdkTool(folder, name) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
  const file = process.platform === 'win32' ? `${name}.exe` : name
  return sdk ? path.join(sdk, folder, file) : file
}

// The emulator chooses its own free port. Other devices may already use this adb server.
async function listenForConsole() {
  const serial = Promise.withResolvers()
  const server = createServer((socket) => {
    let port = ''
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.on('data', (chunk) => {
      port += chunk
      if (port.length > 8) {
        socket.destroy()
      }
    })
    socket.on('end', () => {
      if (server.listening && /^[1-9]\d{3,4}$/.test(port.trim()) && Number(port) < 65535) {
        server.close()
        serial.resolve(`emulator-${port.trim()}`)
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, serial }
}

async function runOwned(spec) {
  let verified = false
  const result = await runProcess({
    ...spec,
    timeoutMs: null,
    terminationBarrier: 'wait-for-posix-group',
    onTreeTerminationVerified() {
      verified = true
    }
  })
  if (!verified) {
    throw new Error(`Could not confirm shutdown of ${spec.program} and its children.`)
  }
  return result
}

async function checkDevice(adb, device, id, signal) {
  const run = async (...args) => {
    const result = await runOwned({ signal, program: adb, args: ['-s', device, ...args] })
    signal.throwIfAborted()
    if (result.code !== 0) {
      throw new Error(
        `adb failed for ${device}: ${result.stderr.trim() || result.signal || result.code}`
      )
    }
    return result.stdout
  }
  const reported = await run('wait-for-device', 'emu', 'avd', 'id')
  if (reported.split(/\r?\n/)[0].trim() !== id) {
    throw new Error(`${device} does not match the emulator we started.`)
  }
  await run('shell', 'until [ "$(getprop sys.boot_completed)" = 1 ]; do sleep 1; done')
}

async function runCheck(avd, seconds, [program, ...args]) {
  const { server, serial } = await listenForConsole()
  const controller = new AbortController()
  const { signal } = controller
  const id = randomUUID()
  const cancel = () => controller.abort(new Error('Android check cancelled.'))
  const deadline = setTimeout(
    () => controller.abort(new Error(`Android check timed out after ${seconds}s.`)),
    seconds * 1000
  )
  for (const name of SIGNALS) {
    process.on(name, cancel)
  }
  let shutdownDeadline
  signal.addEventListener(
    'abort',
    () => {
      serial.reject(signal.reason)
      // A failed process-table probe must not strand the wrapper in shutdown verification.
      shutdownDeadline = setTimeout(() => {
        console.error('[android:check] Could not confirm shutdown. A child may still be running.')
        process.exit(1)
      }, SHUTDOWN_GRACE_SECONDS * 1000)
    },
    { once: true }
  )
  const emulator = runOwned({
    signal,
    program: sdkTool('emulator', 'emulator'),
    args: [
      '-avd',
      avd,
      '-id',
      id,
      '-no-window',
      '-no-audio',
      '-no-boot-anim',
      '-no-snapshot',
      '-no-metrics',
      '-read-only',
      '-report-console',
      `tcp:${server.address().port}`,
      // Backstop if the wrapper itself is killed.
      '-idle-grpc-timeout',
      String(seconds + SHUTDOWN_GRACE_SECONDS)
    ],
    stdio: ['ignore', 'inherit', 'inherit']
  })
  void emulator.then(
    (result) => controller.abort(new Error(`Emulator exited with ${result.signal ?? result.code}`)),
    (error) => controller.abort(error)
  )
  try {
    const device = await serial.promise
    const adb = sdkTool('platform-tools', 'adb')
    await checkDevice(adb, device, id, signal)
    console.log(`Android serial: ${device}`)
    const result = await runOwned({
      signal,
      program: program === 'adb' ? adb : program,
      args,
      env: { ...process.env, ANDROID_SERIAL: device },
      stdio: 'inherit'
    })
    signal.throwIfAborted()
    if (result.code === null) {
      throw new Error(`Android check stopped by ${result.signal}`)
    }
    return result.code
  } finally {
    clearTimeout(deadline)
    server.close()
    controller.abort()
    try {
      await emulator
    } finally {
      clearTimeout(shutdownDeadline)
      for (const name of SIGNALS) {
        process.off(name, cancel)
      }
    }
  }
}

async function main(args) {
  const separator = args.indexOf('--')
  const { positionals, values } = parseArgs({
    args: separator === -1 ? args : args.slice(0, separator),
    allowPositionals: true,
    options: { seconds: { type: 'string', default: '600' }, help: { type: 'boolean', short: 'h' } }
  })
  if (values.help) {
    console.log(USAGE)
    return 0
  }
  const seconds = Number(values.seconds)
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds * 1000 > 2 ** 31 - 1) {
    throw new Error('Expected a positive timeout in seconds.')
  }
  if (positionals.length !== 1 || !positionals[0] || separator === -1 || !args[separator + 1]) {
    throw new Error(USAGE)
  }
  return runCheck(positionals[0], seconds, args.slice(separator + 1))
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  console.error(`[android:check] ${error.message}`)
  process.exitCode = 1
}
