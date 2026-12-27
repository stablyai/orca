// What someone filled in or typed on a PDF page. PDFs keep it apart from the page's own text.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const UNREADABLE = '(could not be read)'

// PDF 32000-1, table 165. The reader sets `hidden` for form fields only.
const HIDDEN_FLAG = 0x02

const AnnotationSchema = lazyZodSchema(() =>
  z.object({
    subtype: z.string(),
    hidden: z.boolean().optional(),
    noView: z.boolean().optional(),
    annotationFlags: z.number().optional().catch(undefined),
    contentsObj: z.object({ str: z.string() }).optional().catch(undefined),
    fieldName: z.string().optional().catch(undefined),
    alternativeText: z.string().optional().catch(undefined),
    fieldValue: z
      .union([z.string(), z.array(z.string())])
      .nullish()
      .catch(UNREADABLE),
    buttonValue: z.string().optional().catch(undefined),
    checkBox: z.boolean().optional(),
    radioButton: z.boolean().optional(),
    password: z.boolean().optional(),
    options: z
      .array(z.object({ exportValue: z.string(), displayValue: z.string() }))
      .optional()
      .catch(undefined)
  })
)
type Annotation = z.infer<typeof AnnotationSchema>

// Indented, so a line someone typed can't pass for another field.
const typed = (text: string): string => text.trim().replace(/\r\n?|\n/g, '\n  ')

function fieldText(field: Annotation): string {
  const { fieldValue, options } = field
  const values = (Array.isArray(fieldValue) ? fieldValue : [fieldValue ?? '']).filter(Boolean)
  if (fieldValue === UNREADABLE) {
    return UNREADABLE
  }
  if (field.checkBox) {
    return values.length > 0 && values[0] !== 'Off' ? 'checked' : ''
  }
  if (field.radioButton && field.buttonValue !== values[0]) {
    return ''
  }
  if (field.password && values.length > 0) {
    return '(password, not shown)'
  }
  return values
    .map((value) =>
      typed(options?.find((option) => option.exportValue === value)?.displayValue ?? value)
    )
    .join(', ')
}

/** The page's filled-in form fields and typed notes, one per line; empty when there are none. */
export function filledInText(annotations: readonly unknown[]): string {
  // One field can be drawn twice; two fields with the same label and answer are both kept.
  const lines = new Map<string, string>()
  for (const [index, entry] of annotations.entries()) {
    const { data } = AnnotationSchema.safeParse(entry)
    if (!data || data.hidden || data.noView || (data.annotationFlags ?? 0) & HIDDEN_FLAG) {
      continue
    }
    if (data.subtype === 'FreeText') {
      lines.set(`${index}`, typed(data.contentsObj?.str ?? ''))
    } else if (data.subtype === 'Widget') {
      const text = fieldText(data)
      const name = data.alternativeText?.trim() || data.fieldName
      const line = text && name ? `${name}: ${text}` : text
      lines.set(`${data.fieldName ?? index}\n${line}`, line)
    }
  }
  const filled = [...lines.values()].filter(Boolean)
  return filled.length > 0 ? `[Filled in on this page]\n${filled.join('\n')}` : ''
}
