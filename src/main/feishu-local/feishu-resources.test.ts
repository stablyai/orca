import { expect, it } from 'vitest'
import type { Binding } from './feishu-binding'
import { feishuInput } from './feishu-resources'
import type { FeishuStore } from './feishu-store-ops'

const binding: Binding = {
  account: 'account',
  bot: 'bot',
  app: 'app',
  owner: 'ou_owner',
  chat: 'oc_private',
  pairedAt: 1,
  dmAllowlist: [],
  profile: null
}

function row(body: unknown) {
  return {
    mid: 'om_dm',
    body: JSON.stringify(body),
    kind: 'post' as const,
    path: null,
    route: null,
    dmRoute: null,
    dm: { chatId: 'oc_dm', sender: 'ou_member' }
  }
}

async function promptFor(body: unknown): Promise<string> {
  return (
    await feishuInput(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the member DM path reads no attachment.
      {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the member DM path stores nothing.
      {} as Pick<FeishuStore, 'stored'>,
      binding,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper builds the row shape the member DM path reads.
      row(body) as NonNullable<Awaited<ReturnType<FeishuStore['next']>>>,
      'pi',
      new AbortController().signal
    )
  ).prompt
}

it('tells a member their rich-text images are not read', async () => {
  const prompt = await promptFor({
    content: [
      [
        { tag: 'text', text: 'hello' },
        { tag: 'img', image_key: 'img_one' }
      ]
    ]
  })
  expect(prompt).toContain('hello')
  expect(prompt).toContain('The sender’s attachment will not be read')
})

it('leaves a text-only member rich-text prompt unchanged', async () => {
  const prompt = await promptFor({ content: [[{ tag: 'text', text: 'hello' }]] })
  expect(prompt).toBe('hello')
})
