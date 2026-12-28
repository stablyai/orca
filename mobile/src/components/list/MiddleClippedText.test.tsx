import { Text } from 'react-native'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MiddleClippedText, middleClipSplit } from './MiddleClippedText'

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  Text: 'Text',
  View: 'View'
}))

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const originalSegmenterDescriptor = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')

let activeRenderer: ReactTestRenderer | null = null

afterEach(() => {
  if (activeRenderer) {
    act(() => activeRenderer!.unmount())
    activeRenderer = null
  }
  if (originalSegmenterDescriptor) {
    Object.defineProperty(Intl, 'Segmenter', originalSegmenterDescriptor)
  } else {
    Reflect.deleteProperty(Intl, 'Segmenter')
  }
})

function splitParts(text: string): [string, string] {
  const parts = Array.from(graphemes.segment(text), (part) => part.segment)
  const split = middleClipSplit(text)
  return [parts.slice(0, split).join(''), parts.slice(split).join('')]
}

function renderMiddleClippedText(text: string) {
  if (activeRenderer) {
    act(() => activeRenderer!.unmount())
    activeRenderer = null
  }
  act(() => {
    activeRenderer = create(<MiddleClippedText style={{}}>{text}</MiddleClippedText>)
  })
  return activeRenderer!.root.findAllByType(Text)
}

describe('middleClipSplit', () => {
  it('ignores trailing separators when keeping the final path segment in tail', () => {
    expect(splitParts('/home/user/project/api/')).toEqual(['/home/user/project', '/api/'])
    expect(splitParts('/home/user/longlonglonglonglonglonglongname/')).toEqual([
      '/home/user/longlonglonglonglongl',
      'onglongname/'
    ])
  })

  it('splits at grapheme cluster boundaries so flag emojis stay intact', () => {
    expect(splitParts('/🇺🇸')).toEqual(['/', '🇺🇸'])
  })

  it('returns 0 when Intl.Segmenter is unavailable', () => {
    Object.defineProperty(Intl, 'Segmenter', {
      value: undefined,
      configurable: true,
      writable: true
    })
    expect(middleClipSplit('/🇺🇸')).toBe(0)
  })
})

describe('MiddleClippedText', () => {
  it('renders two Text nodes along grapheme boundaries when Intl.Segmenter is available', () => {
    const flagNodes = renderMiddleClippedText('/🇺🇸')
    expect(flagNodes.map((node) => node.props.children)).toEqual(['/', '🇺🇸'])

    const pathNodes = renderMiddleClippedText('/home/user/project/api/')
    expect(pathNodes.map((node) => node.props.children)).toEqual(['/home/user/project', '/api/'])
  })

  it('renders a single middle-ellipsized Text node when Intl.Segmenter is unavailable', () => {
    Object.defineProperty(Intl, 'Segmenter', {
      value: undefined,
      configurable: true,
      writable: true
    })

    const flagNodes = renderMiddleClippedText('/🇺🇸')
    expect(flagNodes).toHaveLength(1)
    expect(flagNodes[0]?.props.numberOfLines).toBe(1)
    expect(flagNodes[0]?.props.ellipsizeMode).toBe('middle')
    expect(flagNodes[0]?.props.children).toBe('/🇺🇸')

    const pathNodes = renderMiddleClippedText('/home/user/project/api/')
    expect(pathNodes).toHaveLength(1)
    expect(pathNodes[0]?.props.numberOfLines).toBe(1)
    expect(pathNodes[0]?.props.ellipsizeMode).toBe('middle')
    expect(pathNodes[0]?.props.children).toBe('/home/user/project/api/')
  })
})
