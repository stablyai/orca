// @vitest-environment happy-dom
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import { describe, expect, it } from 'vitest'
import { canExportPdfDocument, getPdfDocumentBytes } from './pdf-document-actions'

/** Builds a minimal valid PDF 1.4 containing one editable AcroForm text field with `initialValue`. */
function buildAcroFormPdf(initialValue: string): Uint8Array {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /NeedAppearances true >> >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Annots [4 0 R] >>\nendobj\n',
    `4 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (Title) /V (${initialValue}) /Rect [20 80 260 110] /P 3 0 R >>\nendobj\n`
  ]
  const header = '%PDF-1.4\n'
  const offsets: number[] = [0]
  let body = header
  for (const obj of objects) {
    offsets.push(body.length)
    body += obj
  }
  const xrefStart = body.length
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let index = 1; index < offsets.length; index += 1) {
    xref += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
  return new TextEncoder().encode(body + xref + trailer)
}

async function readTitleField(bytes: Uint8Array): Promise<{ id: string; value: string }> {
  const task = pdfjsLib.getDocument({ data: bytes.slice() })
  const doc = await task.promise
  try {
    const page = await doc.getPage(1)
    const annotations = await page.getAnnotations()
    const field = annotations.find((entry) => entry.fieldName === 'Title')
    return {
      id: String(field?.id ?? ''),
      value: String(field?.fieldValue ?? '')
    }
  } finally {
    await task.destroy()
  }
}

describe('getPdfDocumentBytes AcroForm round-trip', () => {
  it('serializes live annotationStorage edits without clearing them and preserves unmodified PDFs', async () => {
    const original = buildAcroFormPdf('OLD')
    const task = pdfjsLib.getDocument({ data: original.slice() })
    const doc = await task.promise
    try {
      const page = await doc.getPage(1)
      const annotations = await page.getAnnotations()
      const field = annotations.find((entry) => entry.fieldName === 'Title')
      expect(field?.fieldValue).toBe('OLD')
      expect(field?.id).toBeTruthy()

      // Before edits: returns original bytes with OLD.
      const unmodified = await getPdfDocumentBytes(doc, '')
      expect(unmodified).not.toBeNull()
      expect((await readTitleField(unmodified!)).value).toBe('OLD')

      // Live AcroForm edit: export must serialize NEW and keep annotationStorage intact.
      doc.annotationStorage.setValue(String(field!.id), { value: 'NEW' })
      const exported = await getPdfDocumentBytes(doc, '')
      expect(exported).not.toBeNull()
      expect((await readTitleField(exported!)).value).toBe('NEW')
      expect(doc.annotationStorage.size).toBeGreaterThan(0)
    } finally {
      await task.destroy()
    }
  })

  it('decodes base64 fallback bytes when provided and returns null without a loaded document otherwise', async () => {
    expect(await getPdfDocumentBytes(null)).toBeNull()
    const fallback = await getPdfDocumentBytes(null, btoa('%PDF'))
    expect(Array.from(fallback ?? [])).toEqual([37, 80, 68, 70])
  })
})

describe('canExportPdfDocument', () => {
  it('waits until the selected PDF document is ready with no load error', () => {
    expect(canExportPdfDocument({ pdfReady: false, pdfError: null })).toBe(false)
    expect(canExportPdfDocument({ pdfReady: false, pdfError: 'Failed to load PDF preview' })).toBe(
      false
    )
    expect(canExportPdfDocument({ pdfReady: true, pdfError: 'Failed to load PDF preview' })).toBe(
      false
    )
    expect(canExportPdfDocument({ pdfReady: true, pdfError: null })).toBe(true)
  })
})
