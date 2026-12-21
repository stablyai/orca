import { Children, cloneElement, isValidElement, type ReactNode } from 'react'
import { nativeChatProseProps } from './native-chat-prose-direction'

const plainText = (value: string): ReactNode => value

function splitLines(children: ReactNode): ReactNode[][] {
  const lines: ReactNode[][] = [[]]
  for (const child of Children.toArray(children)) {
    const parts =
      typeof child === 'string'
        ? child.split('\n')
        : isValidElement<{ children?: ReactNode }>(child)
          ? splitLines(child.props.children).map((line, index) =>
              cloneElement(child, { key: `${child.key}:${index}` }, line)
            )
          : [child]
    parts.forEach((part, index) => {
      if (index > 0) {
        lines.push([])
      }
      lines.at(-1)!.push(part)
    })
  }
  return lines
}

function proseLines(children: ReactNode): ReactNode[][] {
  const lines = splitLines(children)
  return lines.map((line, index) => (index < lines.length - 1 ? [...line, '\n'] : line))
}

function nodeText(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) =>
      typeof child === 'string' || typeof child === 'number'
        ? String(child)
        : isValidElement<{ children?: ReactNode }>(child)
          ? nodeText(child.props.children)
          : ''
    )
    .join('')
}

// Why: a rendered line can differ from its source line (search snippets trim and drop newlines), so direction follows what is drawn.
function directedLines(rendered: ReactNode) {
  let offset = 0
  const all = proseLines(rendered)
  // Why: a trailing newline would otherwise add an empty row the plain text never showed.
  const kept = all.length > 1 && nodeText(all.at(-1)!) === '' ? all.slice(0, -1) : all
  return kept.map((content) => {
    const value = nodeText(content).replace(/\n$/, '')
    const key = offset
    offset += value.length + 1
    return { content, value, key }
  })
}

export function NativeChatProse({
  text,
  prefix,
  renderText = plainText
}: {
  text: string
  prefix?: ReactNode
  renderText?: (value: string) => ReactNode
}): React.JSX.Element {
  const lines = directedLines(renderText(text))
  return (
    <>
      {lines.map((line) => (
        <span
          key={line.key}
          {...nativeChatProseProps(line.value)}
          className="block min-h-[1lh] whitespace-pre-wrap text-start"
        >
          {line.key === 0 ? prefix : null}
          {line.content}
        </span>
      ))}
    </>
  )
}
