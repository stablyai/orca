import { expect, it } from 'vitest'
import {
  clipboardEventHoldsImageOrFiles,
  shouldApplyCsvClipboardText
} from './csv-clipboard-paste-guard'

it('detects image MIME types and Files without decoding pixels', () => {
  expect(clipboardEventHoldsImageOrFiles(['image/png'], 0)).toBe(true)
  expect(clipboardEventHoldsImageOrFiles(['text/plain', 'image/jpeg'], 0)).toBe(true)
  expect(clipboardEventHoldsImageOrFiles(['Files'], 0)).toBe(true)
  expect(clipboardEventHoldsImageOrFiles(['text/plain'], 2)).toBe(true)
  expect(clipboardEventHoldsImageOrFiles(['text/plain', 'public.utf8-plain-text'], 0)).toBe(false)
  expect(clipboardEventHoldsImageOrFiles(['text/plain'], 0)).toBe(false)
})

it('keeps the selection for image-only pastes that still advertise empty text/plain', () => {
  expect(
    shouldApplyCsvClipboardText({
      hasTextPlain: true,
      text: '',
      types: ['text/plain', 'image/png'],
      fileCount: 0
    })
  ).toBe(false)
  expect(
    shouldApplyCsvClipboardText({
      hasTextPlain: true,
      text: '',
      types: ['text/plain', 'Files'],
      fileCount: 1
    })
  ).toBe(false)
})

it('skips pastes with no text/plain flavor (image-only without a text type)', () => {
  expect(
    shouldApplyCsvClipboardText({
      hasTextPlain: false,
      text: '',
      types: ['image/png'],
      fileCount: 0
    })
  ).toBe(false)
})

it('still applies an empty text paste when the clipboard is text-only (blank cell round trip)', () => {
  expect(
    shouldApplyCsvClipboardText({
      hasTextPlain: true,
      text: '',
      types: ['text/plain'],
      fileCount: 0
    })
  ).toBe(true)
})

it('applies non-empty text even when image types are also present', () => {
  expect(
    shouldApplyCsvClipboardText({
      hasTextPlain: true,
      text: 'Orange\t42',
      types: ['text/plain', 'image/png'],
      fileCount: 0
    })
  ).toBe(true)
})
