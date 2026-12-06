import { describe, expect, it, vi } from 'vitest'
import {
  maskExternalChromiumExecSnapshotResult,
  maskExternalChromiumSnapshotPasswords
} from './external-chromium-password-mask'
import { runExternalChromiumPageInput } from './external-chromium-page-input'

describe('maskExternalChromiumSnapshotPasswords', () => {
  it('masks confirmed password textboxes and nested StaticText lines while leaving empty and non-password fields untouched', async () => {
    const runSteps = vi.fn(async (commands: readonly (readonly string[])[]) =>
      commands.map(([, , ref]) => ({
        success: true,
        result: { value: ref === '@e4' ? 'text' : 'password' }
      }))
    )
    const snapshot = [
      '- form',
      '  - LabelText',
      '    - StaticText "Empty Password "',
      '    - textbox "Empty Password" [ref=e1]',
      '  - LabelText',
      '    - StaticText "Short Password "',
      '    - textbox "Short Password" [ref=e2]: •',
      '      - StaticText "•"',
      '  - LabelText',
      '    - StaticText "Long Password "',
      '    - textbox "Long Password" [disabled, ref=e3]: •••••••••••••••••••••••••',
      '      - StaticText "•••••••••••••••••••••••••"',
      '  - LabelText',
      '    - StaticText "Notes "',
      '    - textbox "Notes" [ref=e4]: •••',
      '      - StaticText "•••"'
    ].join('\n')

    const masked = await maskExternalChromiumSnapshotPasswords({ runSteps }, snapshot)

    expect(runSteps).toHaveBeenCalledTimes(1)
    expect(runSteps).toHaveBeenCalledWith([
      ['get', 'attr', '@e2', 'type'],
      ['get', 'attr', '@e3', 'type'],
      ['get', 'attr', '@e4', 'type']
    ])
    expect(masked).toContain('    - textbox "Empty Password" [ref=e1]\n')
    expect(masked).toContain(
      '    - textbox "Short Password" [ref=e2]: ••••••••\n      - StaticText "••••••••"\n'
    )
    expect(masked).toContain(
      '    - textbox "Long Password" [disabled, ref=e3]: ••••••••\n      - StaticText "••••••••"\n'
    )
    expect(masked).toContain('    - textbox "Notes" [ref=e4]: •••\n      - StaticText "•••"')
    expect(masked).not.toContain('•••••••••')
  })

  it('masks delta treeChange lines and fails closed when ref verification fails', async () => {
    const runSteps = vi.fn(async () => [{ success: false, error: 'stale ref' }])
    const delta = {
      kind: 'delta',
      treeChange: {
        deleteCount: 2,
        lines: [
          '    - textbox "Password" [ref=e2]: •••••••••••••',
          '      - StaticText "•••••••••••••"'
        ]
      }
    }
    const masked = await maskExternalChromiumSnapshotPasswords({ runSteps }, delta)
    expect(masked).toEqual({
      kind: 'delta',
      treeChange: {
        deleteCount: 2,
        lines: ['    - textbox "Password" [ref=e2]: ••••••••', '      - StaticText "••••••••"']
      }
    })
  })

  it('skips helper probes when no bullet-only textbox values appear', async () => {
    const runSteps = vi.fn()
    const snapshot = '- form\n  - textbox "Email" [ref=e1]: alice@example.com'
    expect(await maskExternalChromiumSnapshotPasswords({ runSteps }, snapshot)).toBe(snapshot)
    expect(runSteps).not.toHaveBeenCalled()
  })

  it('reads ref from the attribute block rather than accessible names, covers non-textbox password roles, and fails closed on navigation', async () => {
    const runSteps = vi.fn(async (commands: readonly (readonly string[])[]) =>
      commands.map((command) => {
        if (command[0] === 'eval') {
          return { success: true, result: { result: false } }
        }
        if (command[0] === 'tab') {
          return {
            success: true,
            result: {
              tabs: [
                {
                  active: true,
                  tabId: 't1',
                  targetId: 'target-1',
                  title: 'Login',
                  url: 'https://example.test/login'
                }
              ]
            }
          }
        }
        return {
          success: true,
          result: { value: command[2] === '@e1' ? 'text' : 'password' }
        }
      })
    )
    const expectedTab = {
      active: true,
      tabId: 't1',
      targetId: 'target-1',
      title: 'Login',
      url: 'https://example.test/login'
    }
    const snapshot = [
      '- heading "Section": •••',
      '- textbox "ref=e1" [ref=e2]: •••••••••••',
      '- combobox "Password" [ref=e3]: ••••••••••••'
    ].join('\n')

    const masked = await maskExternalChromiumSnapshotPasswords({ runSteps }, snapshot, expectedTab)
    expect(runSteps.mock.calls[0]?.[0]?.slice(0, 2)).toEqual([
      ['get', 'attr', '@e2', 'type'],
      ['get', 'attr', '@e3', 'type']
    ])
    expect(runSteps.mock.calls[0]?.[0]?.[2]?.[0]).toBe('eval')
    expect(runSteps.mock.calls[0]?.[0]?.[3]).toEqual(['tab'])
    expect(masked).toBe(
      [
        '- heading "Section": •••',
        '- textbox "ref=e1" [ref=e2]: ••••••••',
        '- combobox "Password" [ref=e3]: ••••••••'
      ].join('\n')
    )

    // Navigation during ref verification fails closed even if get attr reports text on the new page.
    const navigatedSteps = vi.fn(async (commands: readonly (readonly string[])[]) =>
      commands.map((command) =>
        command[0] === 'tab'
          ? {
              success: true,
              result: {
                tabs: [
                  {
                    active: true,
                    tabId: 't1',
                    targetId: 'target-1',
                    title: 'Other',
                    url: 'https://example.test/after-nav'
                  }
                ]
              }
            }
          : { success: true, result: { value: 'text' } }
      )
    )
    expect(
      await maskExternalChromiumSnapshotPasswords(
        { runSteps: navigatedSteps },
        '- textbox "Password" [ref=e2]: •••••••••••',
        expectedTab
      )
    ).toBe('- textbox "Password" [ref=e2]: ••••••••')
  })

  it('masks ref-less custom-role passwords, exec batch snapshots, and diff snapshots', async () => {
    const runSteps = vi.fn(async (commands: readonly (readonly string[])[]) =>
      commands.map((command) =>
        command[0] === 'eval'
          ? { success: true, result: { result: true } }
          : { success: true, result: { value: 'password' } }
      )
    )
    const roleImgSnapshot = [
      '- image "RoleImgPW": •••••••••••••',
      '  - StaticText "•••••••••••••"'
    ].join('\n')
    expect(await maskExternalChromiumSnapshotPasswords({ runSteps }, roleImgSnapshot)).toBe(
      ['- image "RoleImgPW": ••••••••', '  - StaticText "••••••••"'].join('\n')
    )

    const batchResult = [
      {
        command: ['snapshot', '-i'],
        success: true,
        result: { snapshot: '- textbox [ref=e1]: •••••••••' }
      },
      {
        command: ['click', '@e5'],
        success: true,
        result: {}
      },
      {
        command: ['snapshot', '-i'],
        success: true,
        result: { snapshot: '- textbox [ref=e1]: ••••••••••••' }
      }
    ]
    runSteps.mockClear()
    expect(
      await maskExternalChromiumExecSnapshotResult(
        { runSteps },
        'browserExec',
        ['batch', 'snapshot -i', 'click @e5', 'snapshot -i'],
        batchResult
      )
    ).toEqual([
      {
        command: ['snapshot', '-i'],
        success: true,
        result: { snapshot: '- textbox [ref=e1]: ••••••••' }
      },
      {
        command: ['click', '@e5'],
        success: true,
        result: {}
      },
      {
        command: ['snapshot', '-i'],
        success: true,
        result: { snapshot: '- textbox [ref=e1]: ••••••••' }
      }
    ])
    // Earlier batch snapshots fail closed with 0 probes; at most 1 probe batch runs for the final step.
    expect(runSteps).toHaveBeenCalledTimes(1)

    // Unified diff: context parent + added child StaticText, top-level sibling context, and removed line failing closed.
    const diffRunSteps = vi.fn(async (commands: readonly (readonly string[])[]) =>
      commands.map((command) =>
        command[2] === '@e2'
          ? { success: true, result: { value: 'password' } }
          : { success: true, result: { value: 'text' } }
      )
    )
    const diffResult = {
      diff: [
        '--- before',
        '+++ after',
        '@@ -1,5 +1,5 @@',
        '   - textbox "Password" [ref=e2]: ••••••••',
        '+    - StaticText "••••••••••••"',
        '-  - textbox "OldPW" [ref=e1]: •••••••••••••••',
        '+- textbox "RootPW" [ref=e2]: ••••••••••••',
        ' - StaticText "•••"'
      ].join('\n')
    }
    expect(
      await maskExternalChromiumExecSnapshotResult(
        { runSteps: diffRunSteps },
        'browserExec',
        ['diff', 'snapshot'],
        diffResult
      )
    ).toEqual({
      diff: [
        '--- before',
        '+++ after',
        '@@ -1,5 +1,5 @@',
        '   - textbox "Password" [ref=e2]: ••••••••',
        '+    - StaticText "••••••••"',
        '-  - textbox "OldPW" [ref=e1]: ••••••••',
        '+- textbox "RootPW" [ref=e2]: ••••••••',
        ' - StaticText "•••"'
      ].join('\n')
    })
  })

  it('reads CSS selector values atomically in main frame, skips main-frame eval when child-frame-scoped, and masks ref values when type mutates', async () => {
    const run = vi.fn(async () => ({ result: { found: true, value: '••••••••' } }))
    const runSteps = vi.fn(async () => [
      { success: true, result: { value: 'text' } },
      { success: true, result: { value: 'SECRET_PASSWORD' } },
      { success: true, result: { value: 'password' } }
    ])

    expect(
      await runExternalChromiumPageInput({ run, runSteps }, 'browserGet', {
        what: 'value',
        selector: '#pw'
      })
    ).toEqual({ value: '••••••••' })
    expect(run).toHaveBeenCalledTimes(1)
    expect(runSteps).not.toHaveBeenCalled()

    // When child-frame-scoped, CSS selectors bypass main-document eval and use the frame-scoped sandwich batch.
    run.mockClear()
    expect(
      await runExternalChromiumPageInput(
        { run, runSteps },
        'browserGet',
        { what: 'value', selector: '#child-field' },
        { withPageCdp: vi.fn(), childFrameScoped: true }
      )
    ).toEqual({ value: '••••••••' })
    expect(run).not.toHaveBeenCalled()
    expect(runSteps).toHaveBeenCalledTimes(1)

    runSteps.mockClear()
    expect(
      await runExternalChromiumPageInput({ run, runSteps }, 'browserGet', {
        what: 'value',
        selector: '@e2'
      })
    ).toEqual({ value: '••••••••' })
    expect(runSteps).toHaveBeenCalledWith(
      [
        ['get', 'attr', '@e2', 'type'],
        ['get', 'value', '@e2'],
        ['get', 'attr', '@e2', 'type']
      ],
      { bail: true }
    )
  })
})
