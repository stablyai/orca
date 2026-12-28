import type React from 'react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import {
  normalizeMarkdownDefaultViewMode,
  type MarkdownDefaultViewMode
} from '../../../../../shared/editor/markdown/markdown-default-view-mode'
import { appStoreActions } from '@/store/actions'

type MarkdownDefaultViewContextMenuProps = {
  /** Switches the right-clicked tab through the normal toggle path (leaves Changes/plugin editors). */
  onSelectView: (mode: MarkdownDefaultViewMode) => void
  children: React.ReactNode
}

/** Right-click on a Markdown tab's view switcher to choose the view new Markdown files open in. */
export function MarkdownDefaultViewContextMenu({
  onSelectView,
  children
}: MarkdownDefaultViewContextMenuProps): React.JSX.Element {
  const t = useTranslate()
  const defaultViewMode = useAppStoreKey('settings', (settings) =>
    normalizeMarkdownDefaultViewMode(settings?.markdownDefaultViewMode)
  )
  const setMarkdownDefaultViewMode = appStoreActions.setMarkdownDefaultViewMode

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="flex shrink-0" data-testid="markdown-view-switcher">
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuLabel>
          {t(
            'auto.components.editor.MarkdownDefaultViewContextMenu.label',
            'Default Markdown View'
          )}
        </ContextMenuLabel>
        <ContextMenuRadioGroup
          value={defaultViewMode}
          onValueChange={(value) => {
            const mode = normalizeMarkdownDefaultViewMode(value)
            setMarkdownDefaultViewMode(mode)
            onSelectView(mode)
          }}
        >
          {(
            ['source', 'rich', 'preview'] as const satisfies readonly MarkdownDefaultViewMode[]
          ).map((mode) => (
            <ContextMenuRadioItem key={mode} value={mode}>
              {mode === 'source'
                ? t('auto.components.editor.EditorViewToggle.4d6ccb7ba6', 'Source')
                : mode === 'rich'
                  ? t('auto.components.editor.EditorViewToggle.aff15f94f5', 'Rich Editor')
                  : t('auto.components.editor.EditorViewToggle.0d193dc03c', 'Preview')}
            </ContextMenuRadioItem>
          ))}
        </ContextMenuRadioGroup>
      </ContextMenuContent>
    </ContextMenu>
  )
}
