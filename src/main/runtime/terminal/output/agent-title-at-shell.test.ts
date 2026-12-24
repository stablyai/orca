import { expect, it } from 'vitest'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'

const PTY = 'pty-agent-title'
const INCARNATION = 'incarnation-1'
const TAB = '11111111-1111-4111-8111-111111111111'
const LEAF = '22222222-2222-4222-8222-222222222222'
const TITLE = '\x1b]0;Gemini CLI\x07'
const COMMAND_FINISHED = '\x1b]133;D;0\x07'

async function paneRunning(foreground: { current: string; onRead?: () => void }) {
  const { runtime, store } = setupLayoutOwnerRuntime()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => foreground.current,
    confirmForegroundProcess: async () => foreground.current,
    supportsForegroundObservation: () => true,
    inspectProcess: async () => {
      foreground.onRead?.()
      return {
        foregroundProcess: foreground.current,
        hasChildProcesses: true,
        foregroundObservation: {
          ptyId: PTY,
          ptyIncarnationId: INCARNATION,
          authorityGeneration: 'authority-1',
          observationEpoch: 1,
          capturedAgeMs: 0,
          verdict: 'observed',
          source: 'pty-master',
          foregroundKind: foreground.current === 'zsh' ? 'shell' : 'non-shell',
          processName: foreground.current
        }
      }
    }
  })
  registerBoundPty(runtime, PTY, WORKTREE_ID, null, {
    tabId: TAB,
    leafId: LEAF,
    incarnationId: INCARNATION
  })
  const session = store.getWorkspaceSession()
  store.setWorkspaceSession({
    ...session,
    tabsByWorktree: {
      [WORKTREE_ID]: (session.tabsByWorktree[WORKTREE_ID] ?? []).map((tab) => ({
        ...tab,
        defaultTitle: 'atlas · 2'
      }))
    }
  })
  let sequence = 0
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
  const write = (data: string) => runtime.onPtyData(PTY, data, ++sequence)
  const output = async (data: string) => {
    write(data)
    await settle()
  }
  const shownTitle = async () => (await runtime.serializeMainTerminalBuffer(PTY))?.lastTitle
  await output(TITLE)
  return { write, output, shownTitle }
}

it('shows the tab default title once the shell is back, and the title of a relaunched agent', async () => {
  const foreground = { current: 'gemini' }
  const pane = await paneRunning(foreground)
  await pane.output(COMMAND_FINISHED)
  expect(await pane.shownTitle()).toBe('Gemini CLI')

  foreground.current = 'zsh'
  await pane.output(COMMAND_FINISHED)
  expect(await pane.shownTitle()).toBe('atlas · 2')

  foreground.current = 'gemini'
  await pane.output(TITLE)
  expect(await pane.shownTitle()).toBe('Gemini CLI')
})

it('keeps a title that arrives while the foreground read still sees the shell', async () => {
  const foreground: { current: string; onRead?: () => void } = { current: 'gemini' }
  const pane = await paneRunning(foreground)
  foreground.current = 'zsh'
  foreground.onRead = () => pane.write(TITLE)
  await pane.output(COMMAND_FINISHED)
  expect(await pane.shownTitle()).toBe('Gemini CLI')
})
