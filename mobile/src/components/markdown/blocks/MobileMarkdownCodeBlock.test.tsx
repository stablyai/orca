// @vitest-environment happy-dom
import { act } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WORKER_REPORT_PATH_FENCE } from '../../../../../src/shared/agent-session/view/messages/mail-payload-display-text'
import { highlightMobileCode } from '../../../files/session-documents/mobile-file-syntax'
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
})
