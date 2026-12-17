import {
  decodeTerminalStreamFrame,
  decodeTerminalStreamText,
  TerminalStreamOpcode
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { runTerminalBinarySubscription } from '../../rpc/methods/terminal/terminal-subscribe-binary'
import { registerTerminalSubscription } from '../../rpc/methods/terminal/terminal-subscription-registration'
import { afterEach, vi } from 'vitest'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import * as emulatorLoader from '../../../daemon/emulation/headless-emulator-loader'

export const grid = { cols: 80, rows: 24 }
export const osc7 = (path: string) => `\x1b]7;file://localhost${path}\x07`

class ColdRuntime extends OrcaRuntimeService {
  cwd(id: string) {
    return this.terminalCwdByPtyId.get(id)
  }

  registerAgent(id: string, agent: 'claude' | 'antigravity' = 'claude') {
    this.registerPty(id, 'test-workspace')
    const pty = this.ptysById.get(id)!
    pty.launchAgent = agent
    return this.issuePtyHandle(pty)
  }

  visible(id: string) {
    return this.readVisibleTerminalState(id)
  }

  async screen(id: string) {
    const visible = await this.readHeadlessVisibleTerminalState(id)
    return visible?.lines.map((line) => line.trimEnd()).filter(Boolean)
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

export async function coldRuntime(controller: Partial<RuntimePtyController> = {}): Promise<{
  runtime: ColdRuntime
  loader: ReturnType<typeof emulatorLoader.createHeadlessEmulatorLoader>
}> {
  const loader = emulatorLoader.createHeadlessEmulatorLoader()
  vi.spyOn(emulatorLoader, 'getLoadedHeadlessEmulator').mockImplementation(
    loader.getLoadedHeadlessEmulator
  )
  vi.spyOn(emulatorLoader, 'loadHeadlessEmulator').mockImplementation(loader.loadHeadlessEmulator)
  vi.spyOn(emulatorLoader, 'isHeadlessEmulatorLoading').mockImplementation(
    loader.isHeadlessEmulatorLoading
  )
  const runtime = new ColdRuntime()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => grid,
    ...controller
  })
  return { runtime, loader }
}

export async function firstPhoneScreen(runtime: ColdRuntime) {
  const registration = registerTerminalSubscription({
    runtime,
    subscriptionId: 'phone',
    connectionId: 'connection',
    requestId: 'request',
    requestSignal: undefined,
    emit: () => {}
  })
  registration.releaseOnPtyExit('p')
  let output = ''
  await runTerminalBinarySubscription({
    runtime,
    registration,
    params: { terminal: 'terminal', viewport: grid },
    sendBinary(bytes) {
      const frame = decodeTerminalStreamFrame(bytes)
      if (
        frame?.opcode === TerminalStreamOpcode.SnapshotChunk ||
        frame?.opcode === TerminalStreamOpcode.Output
      ) {
        output += decodeTerminalStreamText(frame.payload)
      }
    },
    registerBinaryStreamHandler: undefined,
    emit: () => {},
    ptyId: 'p',
    clientId: 'phone',
    viewer: { deviceId: undefined, followsHostRespawn: false },
    pairedDeviceId: undefined,
    isMobile: true,
    supportsDesktopViewportClaims: false,
    supportsWriteUnavailable: false,
    missingHeadlessStateBeforeMobileFit: !runtime.hasHeadlessTerminalState('p'),
    rendererMountRequestedBeforePty: false,
    serializerGenerationBeforeMobileFit: 0,
    onEstablished: () => queueMicrotask(registration.release)
  })
  return output
}
