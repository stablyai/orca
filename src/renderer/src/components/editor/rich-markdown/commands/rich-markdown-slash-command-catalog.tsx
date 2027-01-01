import {
  ChevronRight,
  ImageIcon,
  List,
  ListOrdered,
  Quote,
  Sigma,
  Table2,
  Workflow
} from 'lucide-react'
import { translate } from '@/i18n/i18n'

import {
  icon,
  insertCodeBlock,
  insertTextWithSelection,
  insertToggle,
  isRichMarkdownBlockInsertDisabled,
  textIcon,
  type SlashCommand
} from './rich-markdown-slash-command-primitives'
import { headingSlashCommands } from './rich-markdown-heading-slash-commands'
import { editMathFrom } from '../schema/rich-markdown-inline-math'
import { toggleRichMarkdownChecklist } from '../tables/rich-markdown-cell-checkbox-toggle'

export const slashCommands: SlashCommand[] = [
  ...headingSlashCommands,
  {
    id: 'blockquote',
    get label() {
      return translate('auto.components.editor.rich.markdown.slash.commands.c4c775778b', 'Quote')
    },
    englishLabel: 'Quote',
    aliases: ['blockquote'],
    icon: icon(Quote),
    group: 'Basic blocks',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.6a3def14de',
        'Insert a blockquote.'
      )
    },
    run: (editor) => {
      editor.chain().focus().toggleBlockquote().run()
    }
  },
  {
    id: 'ordered-list',
    get label() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.ed4cf0ebce',
        'Numbered List'
      )
    },
    englishLabel: 'Numbered List',
    aliases: ['ordered', 'ol'],
    icon: icon(ListOrdered),
    group: 'Basic blocks',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.8e00aba296',
        'Create an ordered list.'
      )
    },
    run: (editor) => {
      editor.chain().focus().toggleOrderedList().run()
    }
  },
  {
    id: 'bullet-list',
    get label() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.56ff3237e7',
        'Bullet List'
      )
    },
    englishLabel: 'Bullet List',
    aliases: ['bullet', 'ul'],
    icon: icon(List),
    group: 'Basic blocks',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.c9b9e826b8',
        'Create an unordered list.'
      )
    },
    run: (editor) => {
      editor.chain().focus().toggleBulletList().run()
    }
  },
  {
    id: 'task-list',
    get label() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.d0d2cdfbdb',
        'Check List'
      )
    },
    englishLabel: 'Check List',
    aliases: ['todo', 'task', 'checkbox'],
    icon: icon(List),
    group: 'Basic blocks',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.d766f44867',
        'Create a checklist.'
      )
    },
    run: (editor) => {
      toggleRichMarkdownChecklist(editor)
    }
  },
  {
    id: 'text',
    get label() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.58abdb9d41',
        'Paragraph'
      )
    },
    englishLabel: 'Paragraph',
    aliases: ['plain'],
    icon: icon(List),
    group: 'Basic blocks',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.9a7fe896dc',
        'Start a normal paragraph.'
      )
    },
    run: (editor) => {
      editor.chain().focus().setParagraph().run()
    }
  },
  {
    id: 'toggle-text',
    get label() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.f82c78a2ee',
        'Toggle Text'
      )
    },
    englishLabel: 'Toggle Text',
    aliases: ['details', 'collapse', 'toggle-text'],
    icon: icon(ChevronRight),
    group: 'Basic blocks',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.972ef9aeea',
        'Create a collapsible text section.'
      )
    },
    run: (editor) => {
      insertToggle(editor)
    }
  },
  {
    id: 'code-block',
    get label() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.624b50cf25',
        'Code Block'
      )
    },
    englishLabel: 'Code Block',
    aliases: ['snippet'],
    icon: icon(List),
    group: 'Basic blocks',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.89e327e054',
        'Insert a fenced code block.'
      )
    },
    run: (editor) => {
      if (isRichMarkdownBlockInsertDisabled(editor, 'code-block')) {
        return
      }
      editor.chain().focus().toggleCodeBlock().run()
    }
  },
  {
    id: 'divider',
    get label() {
      return translate('auto.components.editor.rich.markdown.slash.commands.ae8377cf6b', 'Divider')
    },
    englishLabel: 'Divider',
    aliases: ['rule', 'hr'],
    icon: icon(List),
    group: 'Basic blocks',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.fae45ef4d3',
        'Insert a horizontal rule.'
      )
    },
    run: (editor) => {
      if (isRichMarkdownBlockInsertDisabled(editor, 'divider')) {
        return
      }
      editor.chain().focus().setHorizontalRule().run()
    }
  },
  {
    id: 'table',
    get label() {
      return translate('auto.components.editor.rich.markdown.slash.commands.19ea597868', 'Table')
    },
    englishLabel: 'Table',
    aliases: ['grid', 'columns', 'rows'],
    icon: icon(Table2),
    group: 'Advanced',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.67faab829b',
        'Insert a 3x3 markdown table.'
      )
    },
    run: (editor) => {
      if (isRichMarkdownBlockInsertDisabled(editor, 'table')) {
        return
      }
      editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
    }
  },
  {
    id: 'mermaid',
    get label() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.e516d3f6e3',
        'Mermaid Diagram'
      )
    },
    englishLabel: 'Mermaid Diagram',
    aliases: ['diagram', 'flowchart', 'chart', 'graph'],
    icon: icon(Workflow),
    group: 'Advanced',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.0ed9a7b38c',
        'Insert a Mermaid fenced block.'
      )
    },
    run: (editor) => {
      insertCodeBlock(editor, 'mermaid', 'graph TD\n  A[Start] --> B[End]')
    }
  },
  {
    id: 'inline-math',
    get label() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.2bf5544faf',
        'Inline Math'
      )
    },
    englishLabel: 'Inline Math',
    aliases: ['latex', 'equation', 'formula'],
    icon: icon(Sigma),
    group: 'Advanced',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.565907cf7a',
        'Insert inline LaTeX math.'
      )
    },
    run: (editor) => {
      const { from } = editor.state.selection
      editor
        .chain()
        .insertInlineMath({ latex: 'x' })
        .command(editMathFrom('inlineMath', from))
        .run()
    }
  },
  {
    id: 'math-block',
    get label() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.6993a38ad1',
        'Math Block'
      )
    },
    englishLabel: 'Math Block',
    aliases: ['display math', 'latex block', 'equation block'],
    icon: icon(Sigma),
    group: 'Advanced',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.ae7d0f3f37',
        'Insert display LaTeX math.'
      )
    },
    run: (editor) => {
      if (isRichMarkdownBlockInsertDisabled(editor, 'math-block')) {
        return
      }
      const { from } = editor.state.selection
      // The block replaces an empty paragraph, so it can start one position earlier.
      editor
        .chain()
        .insertBlockMath({ latex: 'x' })
        .command(editMathFrom('blockMath', from - 1))
        .run()
    }
  },
  {
    id: 'image',
    get label() {
      return translate('auto.components.editor.rich.markdown.slash.commands.572be8e524', 'Image')
    },
    englishLabel: 'Image',
    aliases: ['img'],
    icon: icon(ImageIcon),
    group: 'Media',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.3324eb391a',
        'Insert an image from your computer.'
      )
    },
    // Electron lacks window.prompt; the editor owns the image input/picker flow.
    run: (editor) => {
      editor.chain().focus().run()
    }
  },
  {
    id: 'emoji',
    get label() {
      return translate('auto.components.editor.rich.markdown.slash.commands.8a30cbaeca', 'Emoji')
    },
    englishLabel: 'Emoji',
    aliases: ['smile', 'reaction', 'icon'],
    icon: textIcon('🙂'),
    group: 'Others',
    get description() {
      return translate(
        'auto.components.editor.rich.markdown.slash.commands.07e1b32396',
        'Insert a plain Unicode emoji.'
      )
    },
    run: (editor) => {
      insertTextWithSelection(editor, '🙂')
    }
  }
]
