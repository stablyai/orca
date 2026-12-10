import { expect, it } from 'vitest'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'

// Cropped Doubao CLI 2.37.1 ConPTY screen; the command and QR payload are omitted.
const approval = [
  '  Bash',
  '❯ Allow once',
  '  Reject',
  '  Reject and stop',
  '',
  '',
  '  ↑↓ navigate | Enter / shortcut confirm | Esc stop'
].join('\n')

it('reports the active approval until the decision has been handled', () => {
  expect(detectTerminalWaitBlockedReason(approval)).toBe('agent-approval-prompt')
  expect(
    detectTerminalWaitBlockedReason(
      approval.replace('❯ Allow once\n  Reject', '  Allow once\n❯ Reject')
    )
  ).toBe('agent-approval-prompt')
  expect(detectTerminalWaitBlockedReason(approval.replace('❯', ' '))).toBeNull()
  expect(
    detectTerminalWaitBlockedReason(`${approval}\n◇ Reject · Handled\n❯  Ask Doubao to do anything`)
  ).toBeNull()
})

it.each([
  [
    'Allow similar commands',
    ['  Allow once [1]', '❯ Allow similar commands [2]', '  Reject [3]', '  Reject and stop [4]']
  ],
  ['Allow folder access once', ['❯ Allow folder access once', '  Reject', '  Reject and stop']],
  ['Allow listed folders once', ['❯ Allow listed folders once', '  Reject', '  Reject and stop']]
] as const)('recognizes the selected %s action', (_, actions) => {
  const frame = [...actions, '', '  ↑↓ navigate | Enter / shortcut confirm | Esc stop'].join('\n')
  expect(detectTerminalWaitBlockedReason(frame)).toBe('agent-approval-prompt')
  expect(detectTerminalWaitBlockedReason(`${frame}\n◇ Allow once · Handled`)).toBeNull()
})

it('distinguishes a QR sign-in screen from an npm launcher update', () => {
  const footer = '请使用豆包移动端扫码并在手机上确认；按 Ctrl+C 可取消'
  expect(detectTerminalWaitBlockedReason(`  ▀▄█ █▀▄\n${footer}`)).toBe('agent-sign-in-prompt')
  expect(detectTerminalWaitBlockedReason(footer)).toBeNull()
  const update = '检测到豆包 CLI 有可用的新版本：2.37.1 -> 2.37.2。\n是否现在更新？[Y/N]'
  expect(detectTerminalWaitBlockedReason(update)).toBe('agent-update-prompt')
  expect(detectTerminalWaitBlockedReason(`${update}\nN\nDOUBAO CLI`)).toBeNull()
})

it('keeps the launcher blocked when an invalid update answer repeats either question', () => {
  const locked = '检测到豆包 CLI 正在运行。退出后立即更新？正在执行的任务会中断。[Y/N]'
  expect(detectTerminalWaitBlockedReason(locked)).toBe('agent-update-prompt')
  expect(
    detectTerminalWaitBlockedReason(
      [`${locked} x`, '请输入 Y 确认退出，或输入 N 取消。', locked].join('\n')
    )
  ).toBe('agent-update-prompt')
  expect(detectTerminalWaitBlockedReason(`${locked} N\nDOUBAO CLI`)).toBeNull()
  expect(
    detectTerminalWaitBlockedReason('请输入 Y 开始更新，或输入 N 跳过并继续。\n是否现在更新？[Y/N]')
  ).toBe('agent-update-prompt')
})
