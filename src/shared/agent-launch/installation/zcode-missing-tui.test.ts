import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { classifyZCodeProbe } from './zcode-missing-tui'

const RECORDED_DESKTOP_BUNDLE = readFileSync(
  join(__dirname, '../../../main/runtime/__fixtures__/zcode-missing-tui.txt'),
  'utf8'
)

it.each([
  ['recorded desktop bundle', 1, RECORDED_DESKTOP_BUNDLE, 'missing-tui'],
  [
    'localized wrapper (#30078)',
    127,
    'zcode: TUI 不可用 — App 包未内置 @zcode/tui（官方 issue zai-org/feedback#29）。',
    'missing-tui'
  ],
  ['healthy build without a TTY', 1, 'TUI 需要交互式终端。', 'interactive'],
  [
    'stack trace through an installed TUI',
    1,
    'Error: ZCode TUI requires an interactive terminal.\n    at run (file:///opt/zcode/node_modules/@zcode/tui/dist/index.js:1:1)',
    'interactive'
  ],
  ['command that could not run', 127, 'env: node: No such file or directory', 'unknown']
])('classifies ZCode probe output: %s', (_name, exitCode, output, expected) => {
  expect(classifyZCodeProbe(exitCode, output)).toBe(expected)
})
