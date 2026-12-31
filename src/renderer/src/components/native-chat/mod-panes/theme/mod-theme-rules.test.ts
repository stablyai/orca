import { expect, it } from 'vitest'
import { plainModThemePalette } from './mod-theme-palette'
import { modThemeStyleSheet } from './mod-theme-rules'

it('lets no text of a plugin reach the style sheet', () => {
  const bad = 'red}body{background:url(https://evil.example/x)'
  const vector = {
    viewBox: 10,
    color: 'surface-2',
    paths: ['M0 0h9v9z', { d: '"/><image href="https://evil.example/x"/>' }]
  }
  const rule = {
    color: 'text-primary',
    backgroundColor: 'surface-1',
    borderColor: bad,
    fontFamily: [bad],
    fontSize: bad,
    radius: bad,
    padding: bad,
    shadow: { x: bad, color: bad },
    rotate: bad,
    fill: { vector }
  }
  const sheet = modThemeStyleSheet(
    {
      UserMessage: rule,
      AssistantMessage: [rule, { ...rule, color: bad }],
      Text: rule,
      Heading: rule,
      ToolUse: rule
    },
    { palette: plainModThemePalette('light'), canvas: [255, 255, 255, 1], open: false },
    new Set(),
    '[data-x]'
  )
  expect(sheet).toContain('background-color:rgb(')
  expect(sheet).not.toMatch(/evil|body|<|href|https/)
  expect(sheet.split('{').length).toBe(sheet.split('}').length)
})

it('takes a heading color only where it reads on the message around it', () => {
  const sheet = (heading: string): string =>
    modThemeStyleSheet(
      { AssistantMessage: { backgroundColor: 'fill-primary' }, Heading: { color: heading } },
      { palette: plainModThemePalette('light'), canvas: [255, 255, 255, 1], open: false },
      new Set(),
      '[data-x]'
    )
  expect(sheet('text-primary')).toContain('"user"] :is(h1')
  expect(sheet('text-primary')).not.toContain('"reply"] :is(h1')
  expect(sheet('on-primary')).toContain('"reply"] :is(h1')
})

it('finds no color under the name of an inherited property', () => {
  const { colorOf } = plainModThemePalette('light')
  expect(['constructor', 'text-constructor', 'toString'].map(colorOf)).toEqual([null, null, null])
})
