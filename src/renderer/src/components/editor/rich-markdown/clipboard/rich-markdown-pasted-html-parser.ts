import { DOMParser, type ParseOptions, type Schema, type Slice } from '@tiptap/pm/model'

const TITLE = ':is(h1, h2, h3, h4, h5, h6, th)'

/** A copied page brings its CSS; read as marks it is saved as `[++link++](url)` and `## **title**`. */
function dropPageStyles(root: ParentNode): void {
  for (const { style } of root.querySelectorAll<HTMLElement>('a[style], a [style]')) {
    if (style.textDecoration.includes('underline')) {
      style.textDecoration = style.textDecoration.replace('underline', '')
    }
  }
  for (const { style } of root.querySelectorAll<HTMLElement>(`${TITLE}[style], ${TITLE} [style]`)) {
    if (/^(?:bold|[5-9])/.test(style.fontWeight)) {
      style.fontWeight = ''
    }
  }
}

class PastedHtmlParser extends DOMParser {
  // ProseMirror has inlined the pasted <style> rules by now, so Office pages are covered too.
  override parseSlice(dom: Node, options?: ParseOptions): Slice {
    if (dom instanceof HTMLElement) {
      dropPageStyles(dom)
    }
    return super.parseSlice(dom, options)
  }
}

export function createPastedHtmlParser(schema: Schema): DOMParser {
  return new PastedHtmlParser(schema, DOMParser.fromSchema(schema).rules)
}
