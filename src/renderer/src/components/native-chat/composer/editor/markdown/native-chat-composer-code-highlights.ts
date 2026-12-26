import {
  createIncrementalSyntaxTokenizer,
  type IncrementalSyntaxTokenizer,
  type SyntaxProgress
} from '@/lib/syntax-highlighting/incremental-syntax-tokenizer'
import {
  readDocumentColorScheme,
  type SyntaxColorScheme
} from '@/lib/syntax-highlighting/syntax-color-scheme'
import { scheduleSyntaxHighlighting } from '@/lib/syntax-highlighting/syntax-highlight-scheduler'
import {
  loadedSyntaxHighlighter,
  loadSyntaxLanguage
} from '@/lib/syntax-highlighting/syntax-highlighter'

// What a keystroke may spend coloring in place; the rest continues in shared idle slices.
const KEYSTROKE_BUDGET_MS = 2
const MAX_HIGHLIGHTED_CODE = 50_000

type Block = {
  language: string
  theme: SyntaxColorScheme
  tokenize: IncrementalSyntaxTokenizer
  code: string
  progress: SyntaxProgress | null
  cancel?: () => void
}

function releaseBlock(block: Block | undefined): void {
  if (!block) {
    return
  }
  block.cancel?.()
  block.tokenize.dispose()
}

/** One editor's code-block coloring, keyed by each block's opening line; `refresh` redraws once
 *  a grammar loads or a long block finishes coloring. */
export function createComposerCodeHighlights(
  refresh: () => void,
  getTheme: () => SyntaxColorScheme = readDocumentColorScheme
) {
  const blocks = new Map<number, Block>()
  const loading = new Set<string>()
  return {
    progress(open: number, language: string, code: string): SyntaxProgress | null {
      if (!language || code.length > MAX_HIGHLIGHTED_CODE) {
        releaseBlock(blocks.get(open))
        blocks.delete(open)
        return null
      }
      const highlighter = loadedSyntaxHighlighter(language)
      if (!highlighter) {
        if (!loading.has(language)) {
          loading.add(language)
          void loadSyntaxLanguage(language).then((status) => {
            loading.delete(language)
            if (status === 'ready') {
              refresh()
            }
          })
        }
        return null
      }
      const theme = getTheme()
      let block = blocks.get(open)
      if (block?.language !== language || block.theme !== theme) {
        releaseBlock(block)
        block = {
          language,
          theme,
          tokenize: createIncrementalSyntaxTokenizer(highlighter, theme),
          code: '',
          progress: null
        }
        blocks.set(open, block)
      }
      if (block.code === code) {
        return block.progress
      }
      block.cancel?.()
      block.code = code
      block.progress = block.tokenize(code, KEYSTROKE_BUDGET_MS)
      if (block.progress.highlightedLength < code.length) {
        const current = block
        current.cancel = scheduleSyntaxHighlighting((budgetMs) => {
          current.progress = current.tokenize(code, budgetMs)
          const done = current.progress.highlightedLength >= code.length
          if (done) {
            refresh()
          }
          return done
        })
      }
      return block.progress
    },
    /** Forgets blocks that are gone, stopping their unfinished coloring. */
    keep(opens: ReadonlySet<number>): void {
      for (const [open, block] of blocks) {
        if (!opens.has(open)) {
          releaseBlock(block)
          blocks.delete(open)
        }
      }
    }
  }
}

export type ComposerCodeHighlights = ReturnType<typeof createComposerCodeHighlights>
