import { DOMParser, type ParseOptions, type Schema, type Slice } from '@tiptap/pm/model'

const TITLE = /^(?:h[1-6]|th)$/

/** A copied page brings its CSS; read as marks it is saved as `[++link++](url)` and `## **title**`. */
function dropPageStyles(parent: Element, parentInLink = false, parentInTitle = false): void {
  // One walk, as the selector `a [style]` climbs every ancestor: 300 ms for 1 MB of deeply nested markup.
  for (let element = parent.firstElementChild; element; element = element.nextElementSibling) {
    const inLink = parentInLink || element.localName === 'a'
    const inTitle = parentInTitle || TITLE.test(element.localName)
    if ((inLink || inTitle) && element instanceof HTMLElement && element.hasAttribute('style')) {
      const { style } = element
      if (inLink && style.textDecoration.includes('underline')) {
        style.textDecoration = style.textDecoration.replace('underline', '')
      }
      if (inTitle && /^(?:bold|[5-9])/.test(style.fontWeight)) {
        style.fontWeight = ''
      }
    }
    dropPageStyles(element, inLink, inTitle)
  }
}

class PastedHtmlParser extends DOMParser {
  constructor(
    schema: Schema,
    private readonly softBreakParser: DOMParser
  ) {
    super(schema, DOMParser.fromSchema(schema).rules)
  }

  // ProseMirror has inlined the pasted <style> rules by now, so Office pages are covered too.
  override parseSlice(dom: Node, options?: ParseOptions): Slice {
    if (dom instanceof HTMLElement) {
      dropPageStyles(dom)
    }
    // Whitespace is kept for the editor's own copies, where a "\n" is a soft break.
    return options?.preserveWhitespace
      ? this.softBreakParser.parseSlice(dom, options)
      : super.parseSlice(dom, options)
  }
}

export function createPastedHtmlParser(schema: Schema, softBreakParser: DOMParser): DOMParser {
  return new PastedHtmlParser(schema, softBreakParser)
}
