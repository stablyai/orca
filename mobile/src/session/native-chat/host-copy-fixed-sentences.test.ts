import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HOST_COPY } from '../../../../src/shared/host-copy/host-copy'
import type { Translate } from '../../i18n/mobile-i18n'
import { nativeChatNoticeBlock } from '../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import type { NativeChatTextBlock } from '../../../../src/shared/native-chat/native-chat-types'
import { hostCopyMessageText, hostCopyStatusRowText } from './host-copy-text'
import { quietNoticeText } from './transcript/notices/native-chat-notice-line-text'

const catalog: unknown = JSON.parse(
  readFileSync(new URL('../../i18n/locales/zh-Hant.json', import.meta.url), 'utf8')
)
const zhHant: Translate = (key, fallback) => {
  const value = key
    .split('.')
    .reduce<unknown>((node, part) => Reflect.get(Object(node), part), catalog)
  return typeof value === 'string' ? value : fallback
}

describe('phone fixed journal and command sentences', () => {
  it('reads the fallback row, the Pi warning and the command reply in the phone language', () => {
    expect(
      hostCopyStatusRowText(
        { text: HOST_COPY.claudeUnrenderableContent, providerFrame: { kind: 'x' } },
        zhHant
      )
    ).toBe('Claude 傳送了 Quibo 目前還無法顯示的內容')
    expect(
      hostCopyStatusRowText({ text: HOST_COPY.piDialogTooLarge, tone: 'warning' }, zhHant)
    ).toBe('Pi 要求的對話方塊過大，或超過可同時開啟的對話方塊上限，因此 Quibo 已將其取消。')
    expect(hostCopyMessageText(HOST_COPY.commandNotStarted, zhHant)).toBe('命令尚未開始執行。')
  })

  it('leaves other rows and replies as the host wrote them', () => {
    expect(hostCopyStatusRowText({ text: HOST_COPY.claudeUnrenderableContent }, zhHant)).toBeNull()
    expect(
      hostCopyStatusRowText({ text: HOST_COPY.piDialogTooLarge, tone: 'notice' }, zhHant)
    ).toBeNull()
    expect(hostCopyMessageText('Compaction failed', zhHant)).toBe('Compaction failed')
  })

  it('reads an untoned fallback row, which shows as a quiet line, in the phone language', () => {
    const fallback: NativeChatTextBlock = {
      type: 'text',
      text: HOST_COPY.claudeUnrenderableContent,
      providerFrame: {
        provider: 'claude',
        kind: 'message:assistant:content:new_feature',
        payload: { head: '{}', byteLength: 2, digest: 'd', truncated: false }
      }
    }
    expect(nativeChatNoticeBlock([fallback])).toBeUndefined()
    expect(quietNoticeText([fallback], zhHant)).toBe('Claude 傳送了 Quibo 目前還無法顯示的內容')
    expect(quietNoticeText([{ ...fallback, text: 'Claude used a new tool' }], zhHant)).toBe(
      'Claude used a new tool'
    )
  })
})
