import { afterEach, describe, expect, it, vi } from 'vitest'
import { revealCreatedTerminal } from './terminal-create-reveal'
import type { RuntimeTerminalPresentation } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'

type RevealArgs = Parameters<typeof revealCreatedTerminal>[0]

function revealArgs(
  overrides: Pick<RevealArgs, 'notifier' | 'presentation'> & Partial<RevealArgs>
): RevealArgs {
  return {
    workspace: { id: 'repo::/w', path: '/w' },
    ptyId: 'pty-1',
    handle: 'term_1',
    cwd: '/w',
    launchOpts: {},
    effectiveLaunchConfig: undefined,
    launchToken: undefined,
    adoptedStablePane: false,
    opts: {},
    tabId: 'tab-1',
    leafId: 'leaf-1',
    ...overrides
  }
}

function revealWithoutWindow(presentation: RuntimeTerminalPresentation | undefined) {
  return revealCreatedTerminal(revealArgs({ notifier: null, presentation }))
}

describe('revealCreatedTerminal without a window to reveal into', () => {
  it('warns only when the caller explicitly asked for focus', async () => {
    expect(await revealWithoutWindow(undefined)).toEqual({ surface: 'background' })
    expect(await revealWithoutWindow('background')).toEqual({ surface: 'background' })
    const focused = await revealWithoutWindow('focused')
    expect(focused.surface).toBe('background')
    expect(focused.warning).toBeDefined()
  })
})

describe('revealCreatedTerminal for a background create', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function revealBackground({
    reveal = vi.fn(async () => ({ tabId: 'tab-1' })),
    ...overrides
  }: Partial<RevealArgs> & {
    reveal?: NonNullable<RevealArgs['notifier']>['revealTerminalSession']
  } = {}) {
    const result = revealCreatedTerminal(
      revealArgs({
        notifier: { revealTerminalSession: reveal, rememberLaunchRecipe: vi.fn() },
        presentation: 'background',
        ...overrides
      })
    )
    return { reveal, result }
  }

  it('skips window reveal for minted, caller-named, and adopted background panes because main layout already owns the tab', async () => {
    const minted = revealBackground()
    expect(await minted.result).toEqual({ surface: 'background', warning: undefined })
    expect(minted.reveal).not.toHaveBeenCalled()

    const named = revealBackground({ opts: { tabId: 'tab-1', leafId: 'leaf-1' } })
    expect(await named.result).toEqual({ surface: 'background', warning: undefined })
    expect(named.reveal).not.toHaveBeenCalled()

    const adopted = revealBackground({ adoptedStablePane: true })
    expect(await adopted.result).toEqual({ surface: 'background', warning: undefined })
    expect(adopted.reveal).not.toHaveBeenCalled()
  })
})
