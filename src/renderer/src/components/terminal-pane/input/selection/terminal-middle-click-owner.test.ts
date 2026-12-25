import { expect, it } from 'vitest'
import {
  resolveTerminalMiddleClickOwner,
  type TerminalMiddleClickOwner
} from './terminal-middle-click-owner'

type OwnerArgs = Parameters<typeof resolveTerminalMiddleClickOwner>[0]

const base: OwnerArgs = {
  primaryPasteEnabled: false,
  mouseTrackingMode: 'none',
  forceSelection: false,
  modified: false,
  hasSelection: false,
  linkAtPoint: false,
  middleClickBehavior: 'open'
}

it('claims autoscroll only when no terminal owner would consume the middle press', () => {
  const cases: { name: string; args: OwnerArgs; expected: TerminalMiddleClickOwner }[] = [
    { name: 'unowned press autoscrolls', args: base, expected: 'autoscroll' },
    {
      name: 'primary paste enabled owns the press',
      args: { ...base, primaryPasteEnabled: true },
      expected: 'paste'
    },
    {
      name: 'link under the pointer owns the press',
      args: { ...base, linkAtPoint: true },
      expected: 'link'
    },
    {
      name: 'link beats paste',
      args: { ...base, linkAtPoint: true, primaryPasteEnabled: true },
      expected: 'link'
    },
    {
      name: 'link beats mouse tracking',
      args: { ...base, linkAtPoint: true, mouseTrackingMode: 'any' },
      expected: 'link'
    },
    {
      name: 'links disabled by setting fall through to autoscroll',
      args: { ...base, linkAtPoint: true, middleClickBehavior: 'none' },
      expected: 'autoscroll'
    },
    {
      name: 'an existing selection disables the link gesture',
      args: { ...base, linkAtPoint: true, hasSelection: true },
      expected: 'autoscroll'
    },
    {
      name: 'selection plus paste enabled pastes instead of opening the link',
      args: { ...base, linkAtPoint: true, hasSelection: true, primaryPasteEnabled: true },
      expected: 'paste'
    },
    {
      name: 'mouse tracking app owns the press',
      args: { ...base, mouseTrackingMode: 'vt200' },
      expected: 'tui'
    },
    {
      name: 'mouse tracking beats paste',
      args: { ...base, mouseTrackingMode: 'any', primaryPasteEnabled: true },
      expected: 'tui'
    },
    {
      name: 'selection modifier makes paste the sole owner under tracking',
      args: {
        ...base,
        mouseTrackingMode: 'any',
        primaryPasteEnabled: true,
        forceSelection: true,
        modified: true
      },
      expected: 'paste'
    },
    {
      name: 'modified press is never claimed',
      args: { ...base, modified: true },
      expected: 'none'
    },
    {
      name: 'modified press still pastes when enabled',
      args: { ...base, modified: true, primaryPasteEnabled: true },
      expected: 'paste'
    }
  ]

  for (const { name, args, expected } of cases) {
    expect(resolveTerminalMiddleClickOwner(args), name).toBe(expected)
  }
})
