// @vitest-environment happy-dom
import { act } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentMessageSource } from '../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { foldedMailCard } from '../../../../../src/shared/agent-session/view/messages/folded-mail-card'
import { WORKER_REPORT_PATH_FENCE } from '../../../../../src/shared/agent-session/view/messages/mail-payload-display-text'
import { highlightMobileCode } from '../../../files/session-documents/mobile-file-syntax'
import { parseMobileMarkdownTree } from '../parsing/mobile-markdown-tree'
import { MobileMarkdownCodeBlock } from './MobileMarkdownCodeBlock'

const copyButtonProps: Array<{ text: string; accessibilityLabel: string }> = []

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('../../../files/session-documents/mobile-file-syntax', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../files/session-documents/mobile-file-syntax')>()
  return {
    ...actual,
    highlightMobileCode: vi.fn(actual.highlightMobileCode)
  }
})
vi.mock('../../code-presentation/MobileSourceCopyButton', () => ({
  chatActionIcon: { size: 16, strokeWidth: 1.5, absoluteStrokeWidth: true },
  paddedIconButton: {},
  MobileSourceCopyButton: (props: { text: string; accessibilityLabel: string }) => {
    copyButtonProps.push({ text: props.text, accessibilityLabel: props.accessibilityLabel })
    return null
  }
}))

const mounted: ReactTestRenderer[] = []

function renderBlock(code: string, language?: string): ReactTestRenderer {
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(
      <MobileMarkdownCodeBlock
        code={code}
        language={language}
        codeText={{ fontSize: 13, lineHeight: 19 }}
        textScale={1}
        fadeColor="#000000"
      />
    )
  })
  mounted.push(tree)
  return tree
}

function textContents(tree: ReactTestRenderer): string[] {
  const values: string[] = []
  const visit = (node: unknown): void => {
    if (typeof node === 'string') {
      values.push(node)
      return
    }
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (node && typeof node === 'object' && 'children' in node) {
      visit(node.children)
    }
  }
  visit(tree.toJSON())
  return values
}

afterEach(() => {
  copyButtonProps.length = 0
  vi.mocked(highlightMobileCode).mockClear()
  for (const tree of mounted.splice(0)) {
    act(() => {
      tree.unmount()
    })
  }
})

describe('MobileMarkdownCodeBlock', () => {
  it('labels worker report-path blocks as Path, skips highlighting, and strips a trailing newline on copy', () => {
    const path = 'C:\\worker\\报告 #1.md'
    const tree = renderBlock(`${path}\n`, WORKER_REPORT_PATH_FENCE)
    const texts = textContents(tree)

    expect(texts).toContain('Path')
    expect(texts).not.toContain(WORKER_REPORT_PATH_FENCE)
    expect(highlightMobileCode).not.toHaveBeenCalled()
    expect(copyButtonProps).toEqual([{ text: path, accessibilityLabel: 'Copy path' }])
  })

  it('keeps standard code fence labels and copy behavior unchanged', () => {
    const snippet = 'const n = 1\n'
    const tree = renderBlock(snippet, 'ts')
    const texts = textContents(tree)

    expect(texts).toContain('ts')
    expect(highlightMobileCode).toHaveBeenCalledWith(snippet, 'ts')
    expect(copyButtonProps).toEqual([{ text: snippet, accessibilityLabel: 'Copy code' }])
  })

  it('parses and renders the report-path block with its Path copy action after an unclosed body fence', () => {
    const path = '/tmp/worker/report.md'
    const payload = JSON.stringify({ dispatchId: 'ctx_1', outcome: 'succeeded', reportPath: path })
    const body = 'Log output:\n```ts\nconst x = 1'
    const makeBanner = (id: string) => {
      const text = [
        '──── From: TERM_SCOUT (term_scout) (worker_done) ────',
        'Subject: Done',
        body,
        `[Payload: ${payload}]`,
        `[Reply: orca orchestration reply --id ${id} --body '...']`,
        '─'.repeat(60)
      ].join('\n')
      const range = (value: string): readonly [number, number] => {
        const start = text.indexOf(value)
        return [start, start + value.length]
      }
      return {
        text,
        mail: {
          messageId: id,
          runId: 'run_1',
          from: 'term_scout',
          content: { subject: range('Done'), body: range(body), payload: range(payload) }
        }
      }
    }
    const first = makeBanner('msg_aaaaaaaaaaaa')
    const second = makeBanner('msg_bbbbbbbbbbbb')
    const prefix = '[Orca: 2 messages, oldest first.]\n\n'
    const shift = (by: number, mail: (typeof first)['mail']) => ({
      ...mail,
      content: {
        subject: [mail.content.subject[0] + by, mail.content.subject[1] + by] as const,
        body: [mail.content.body[0] + by, mail.content.body[1] + by] as const,
        payload: [mail.content.payload[0] + by, mail.content.payload[1] + by] as const
      }
    })
    const from: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
        dispatchId: null,
        messages: [
          shift(prefix.length, first.mail),
          shift(prefix.length + first.text.length + 2, second.mail)
        ]
      }
    }
    const fullText = `${prefix}${first.text}\n\n${second.text}`
    const itemBody = foldedMailCard([{ type: 'text', text: fullText }], from)!.items[1]!.body
    const parsed = parseMobileMarkdownTree(itemBody, false)
    const reportNode = parsed.children.find(
      (node) => node.type === 'code' && node.lang === WORKER_REPORT_PATH_FENCE
    )
    expect(reportNode?.type).toBe('code')
    if (!reportNode || reportNode.type !== 'code') {
      return
    }
    const tree = renderBlock(`${reportNode.value}\n`, reportNode.lang ?? undefined)
    expect(textContents(tree)).toContain('Path')
    expect(copyButtonProps).toEqual([{ text: path, accessibilityLabel: 'Copy path' }])
  })
})
