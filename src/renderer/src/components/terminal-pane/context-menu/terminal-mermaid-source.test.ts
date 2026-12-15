import { expect, it } from 'vitest'
import { terminalMermaidSource } from './terminal-mermaid-source'

it('unwraps only a single complete Mermaid fence and preserves diagram indentation', () => {
  const selection = '  ~~~~Mermaid\r\nflowchart TD\r\n  A --> B\r\n'
  expect(terminalMermaidSource(`${selection}~~~~~`)).toBe('flowchart TD\n  A --> B')
  expect(terminalMermaidSource(`${selection}~~~`)).toBeNull()
  expect(terminalMermaidSource('~~~mermaid\ngraph TD\n```')).toBeNull()
  expect(terminalMermaidSource(`${selection}~~~~\n${selection}~~~~`)).toBeNull()
})
