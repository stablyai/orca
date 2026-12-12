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
  expect(clipboardEventHasRealText(paste(' \n', ['image.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste('shot.png', ['shot.png']))).toBe(false)
  expect(clipboardEventHasRealText(paste('shot.png\nrow', ['shot.png']))).toBe(true)
})

it("treats a browser Copy Image URL as the image's label", () => {
  const url = 'https://example.com/cat.png?size=2&dpr=1'
  const copyImage = (text: string, html: string, files = ['image.png'], type = 'image/png') =>
    paste(text, files, type, html)
  const srcImage = `<meta charset="utf-8"><img src="${url.replace('&', '&amp;')}" alt="cat">`
  expect(clipboardEventHasRealText(copyImage(url, srcImage))).toBe(false)
  expect(clipboardEventHasRealText(copyImage(`${url}\r\n`, srcImage))).toBe(false)
  const srcsetLabel = 'https://cdn.example.com/cat-2x.png'
  const srcsetImage = `<img src="${url}" srcset="/cat-1x.png 1x, ${srcsetLabel} 2x" alt="a > b">`
  expect(clipboardEventHasRealText(copyImage(srcsetLabel, srcsetImage))).toBe(false)
  const windowsFragment = `<html>\r\n<body>\r\n<!--StartFragment--><img src="${url}"/><!--EndFragment-->\r\n</body>\r\n</html>`
  expect(clipboardEventHasRealText(copyImage(url, windowsFragment))).toBe(false)
  const dataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  expect(clipboardEventHasRealText(copyImage(dataUrl, `<img src="${dataUrl}">`))).toBe(false)

  expect(clipboardEventHasRealText(copyImage(url, srcImage, ['a.png', 'b.png']))).toBe(true)
  expect(
    clipboardEventHasRealText(copyImage(url, srcImage, ['notes.pdf'], 'application/pdf'))
  ).toBe(true)
  expect(clipboardEventHasRealText(copyImage(url, srcImage, []))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(`${url}\nQ1\t42`, srcImage))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(`see ${url}`, srcImage))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(url, ''))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(url, `${srcImage}${srcImage}`))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(url, `<p>${url}</p>${srcImage}`))).toBe(true)
  expect(clipboardEventHasRealText(copyImage(url, `${'<span>'.repeat(20)}${srcImage}`))).toBe(true)
})

it('pastes spreadsheet and Office text that comes with a picture', () => {
  const url = 'https://example.com/report'
  const excelCell = `<style>td{mso-number-format:General}</style><table><tr><td>${url}</td></tr></table>`
  expect(clipboardEventHasRealText(paste(url, ['image.png'], 'image/png', excelCell))).toBe(true)
  const officeText = 'Quarterly revenue grew'
  const officeHtml = `<p class="MsoNormal">${officeText}</p>`
  expect(clipboardEventHasRealText(paste(officeText, ['image.png'], 'image/png', officeHtml))).toBe(
    true
  )
})
