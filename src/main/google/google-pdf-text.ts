// A PDF's text, extracted here so the file never goes to another service. Loaded only when a PDF
// is read, since the PDF reader is large.

import { filledInText } from './google-pdf-filled-in-text'

/** Each page's text and what was filled in on it, pages separated by a marked line. */
export async function pdfText(data: Uint8Array): Promise<{ text: string; pages: number }> {
  // The reader runs its worker in this thread when the worker's module is already loaded.
  if (!Reflect.has(globalThis, 'pdfjsWorker')) {
    Reflect.set(globalThis, 'pdfjsWorker', await import('pdfjs-dist/legacy/build/pdf.worker.mjs'))
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = pdfjs.getDocument({
    data,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0
  })
  const doc = await task.promise
  try {
    const pages: string[] = []
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number)
      try {
        const content = await page.getTextContent()
        const line = content.items
          .map((item) => ('str' in item ? `${item.str}${item.hasEOL ? '\n' : ''}` : ''))
          .join('')
        const filledIn = await page
          .getAnnotations()
          .then(filledInText)
          .catch(() => '[What was filled in on this page could not be read]')
        const text = [line.trim(), filledIn].filter(Boolean).join('\n\n')
        pages.push(`--- page ${number} ---\n${text}`)
      } finally {
        page.cleanup()
      }
    }
    return { text: pages.join('\n\n'), pages: doc.numPages }
  } finally {
    await task.destroy()
  }
}
