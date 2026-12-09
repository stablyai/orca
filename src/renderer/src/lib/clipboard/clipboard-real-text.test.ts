// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { clipboardEventHasRealText } from './clipboard-real-text'

function paste(text: string, fileNames: string[], fileType = 'image/png', html = '') {
  const files = fileNames.map((name) => ({ name }))
  return {
    clipboardData: {
      items: files.map((file) => ({ type: fileType, getAsFile: () => file })),
      files,
      getData: (format: string) =>
        format === 'text/plain' ? text : format === 'text/html' ? html : ''
    }
  }
}

it('treats text beyond copied-file labels as real text', () => {
  expect(clipboardEventHasRealText(paste('Q1\t42', ['image.png']))).toBe(true)
  expect(clipboardEventHasRealText(paste('', ['image.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste('shot.png', ['shot.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste('shot.png\nrow', ['shot.png']))).toBe(true)
})

it("treats a copied image's own URL as its label", () => {
  const url = 'https://example.com/cat.png?size=2&dpr=1'
  const copyImage = (text: string, src = url, files = ['image.png'], type = 'image/png') =>
    paste(text, files, type, `<img src="${src.replace('&', '&amp;')}" alt="cat">`)
  expect(clipboardEventHasRealText(copyImage(url))).toBe(false)
  expect(clipboardEventHasRealText(copyImage(`${url}\r\n`))).toBe(false)
  const dataUrl = 'data:image/png;base64,iVBORw0KGgo='
  expect(clipboardEventHasRealText(copyImage(dataUrl, dataUrl))).toBe(false)
  expect(clipboardEventHasRealText(copyImage(url, url, ['a.png', 'b.png']))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(url, url, ['notes.pdf'], 'application/pdf'))).toBe(
    true
  )
  expect(clipboardEventHasRealText(copyImage(url, url, []))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(`${url}\nQ1\t42`))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(`see ${url}`))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(url, 'https://example.com/other.png'))).toBe(true)
  expect(clipboardEventHasRealText(paste(url, ['image.png']))).toBe(true)
  const candidate = 'https://cdn.example.com/cat-2x.png'
  const srcsetImage = `<img src="${url}" srcset="/cat-1x.png 1x, ${candidate} 2x">`
  expect(clipboardEventHasRealText(paste(candidate, ['image.png'], 'image/png', srcsetImage))).toBe(
    false
  )
  const relativeSrcset = `<img src="${url}" srcset="cat-1x.png 1x,/img/cat.png?w=2&amp;q=75 2x">`
  expect(
    clipboardEventHasRealText(
      paste('https://example.com/img/cat.png?w=2&q=75', ['image.png'], 'image/png', relativeSrcset)
    )
  ).toBe(false)
  expect(
    clipboardEventHasRealText(
      paste('https://example.com/cat-1x.png', ['image.png'], 'image/png', relativeSrcset)
    )
  ).toBe(false)
  expect(
    clipboardEventHasRealText(
      paste('https://example.com/1x.png', ['image.png'], 'image/png', relativeSrcset)
    )
  ).toBe(true)
  const spreadsheetCell = `<table><tr><td><a href="${url}">${url}</a></td></tr></table>`
  expect(clipboardEventHasRealText(paste(url, ['image.png'], 'image/png', spreadsheetCell))).toBe(
    true
  )
})
