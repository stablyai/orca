import { Children, cloneElement, isValidElement, type ReactNode } from 'react'
import { nativeChatProseProps } from './native-chat-prose-direction'

const plainText = (value: string): ReactNode => value

function proseLines(children: ReactNode): ReactNode[][] {
  const lines: ReactNode[][] = [[]]
  for (const child of Children.toArray(children)) {
    const parts =
      typeof child === 'string'
        ? child.split('\n')
        : isValidElement<{ children?: ReactNode }>(child)
          ? proseLines(child.props.children).map((line, index) =>
              cloneElement(child, { key: `${child.key}:${index}` }, line)
            )
          : [child]
    parts.forEach((part, index) => {
      if (index > 0) {
        lines.at(-1)!.push('\n')
        lines.push([])
      }
      lines.at(-1)!.push(part)
    })
  }
  return lines
}

function directedLines(text: string, rendered: ReactNode) {
  const directions = text.split('\n')
  let offset = 0
  return proseLines(rendered).map((content, index) => {
    const value = directions[index] ?? ''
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
  const lines = directedLines(text, renderText(text))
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
