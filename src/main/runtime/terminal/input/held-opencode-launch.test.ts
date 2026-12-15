import { expect, it } from 'vitest'
import { startHeldPromptPane } from './held-agent-prompt-pane.test-support'

it('submits a short OpenCode 2 launch paste only while the composer still holds it', async () => {
  const prompt = 'Continue where you left off.'
  const screen = (text: string) =>
    `\x1b[2J\x1b[H┃\r\n┃  ${text}\r\n┃\r\n┃  Build · Fake Model\r\n╹▀▀▀\x1b[2;${4 + text.length}H\x1b[?25h`
  for (const draft of [prompt, 'Edited by the user']) {
    const pane = await startHeldPromptPane({
      agent: 'opencode2',
      idleScreen: screen(''),
      afterPaste: screen(draft),
      onEnter: (n) => (n === 2 ? screen('') : undefined)
    })
    try {
      let settled: Promise<void> | undefined
      await pane.send(prompt, {
        inputKind: 'launch',
        composerReady: true,
        onHeldPromptRetry: (retry) => {
          settled = retry
        }
      })
      await settled
      expect(pane.bareEnters()).toBe(draft === prompt ? 2 : 1)
    } finally {
      pane.exit()
    }
  }
})
