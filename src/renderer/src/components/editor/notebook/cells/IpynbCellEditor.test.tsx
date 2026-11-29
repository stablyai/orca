// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IpynbCellSource } from './IpynbCellEditor'
import type { IpynbCell } from '../document/ipynb-parse'

vi.mock('@/lib/editor/monaco/monaco-setup', async () => ({
  monaco: await import('monaco-editor/esm/vs/editor/editor.api.js')
}))

const cell: IpynbCell = {
  id: 'a',
  kind: 'markdown',
  language: 'markdown',
  source: '$x^2$',
  executionCount: null,
  outputs: []
}
let root: Root | null = null

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // happy-dom has no canvas; Monaco only measures font widths with it.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Monaco reads only measureText from this stub.
    {
      measureText: (text: string) => ({ width: text.length * 7 })
    } as unknown as CanvasRenderingContext2D
  )
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

async function mountEditingCell(): Promise<{
  textarea: HTMLTextAreaElement
  onDeactivate: ReturnType<typeof vi.fn>
}> {
  const host = document.createElement('div')
  document.body.append(host)
  const onDeactivate = vi.fn()
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <IpynbCellSource
        modelKey={null}
        cell={cell}
        source={cell.source}
        active
        onActivate={() => {}}
        onDeactivate={onDeactivate}
        onChange={() => {}}
      />
    )
  })
  const textarea = host.querySelector('textarea')
  if (!textarea || document.activeElement !== textarea) {
    throw new Error('Monaco did not take focus on mount')
  }
  return { textarea, onDeactivate }
}

// Monaco reports widget blur from a zero-delay timeout after the native blur.
async function settleMonacoBlur(): Promise<void> {
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
}

// Window blur fires blur on the focused element but leaves it as document.activeElement.
function loseWindowFocus(textarea: HTMLTextAreaElement): void {
  textarea.dispatchEvent(new FocusEvent('blur'))
}

it('ends editing when focus moves elsewhere in the window', async () => {
  const { textarea, onDeactivate } = await mountEditingCell()
  textarea.blur()
  await settleMonacoBlur()
  expect(onDeactivate).toHaveBeenCalledTimes(1)
})

it('keeps editing across an app switch', async () => {
  const { textarea, onDeactivate } = await mountEditingCell()
  loseWindowFocus(textarea)
  await settleMonacoBlur()
  window.dispatchEvent(new FocusEvent('focus'))
  expect(onDeactivate).not.toHaveBeenCalled()
})

it('ends editing on return when focus moved elsewhere while the window was away', async () => {
  const { textarea, onDeactivate } = await mountEditingCell()
  loseWindowFocus(textarea)
  await settleMonacoBlur()
  const other = document.createElement('button')
  document.body.append(other)
  other.focus()
  expect(onDeactivate).not.toHaveBeenCalled()
  window.dispatchEvent(new FocusEvent('focus'))
  expect(onDeactivate).toHaveBeenCalledTimes(1)
})
