import React from 'react'
import { Input } from '@/components/ui/input'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { useTranslate } from '@/i18n/use-translate'
import type { useProjectItemTitleEdit } from './use-project-item-text-edit'

export function ProjectItemTitle({
  title,
  editable,
  edit
}: {
  title: string
  editable: boolean
  edit: ReturnType<typeof useProjectItemTitleEdit>
}): React.JSX.Element {
  const t = useTranslate()
  return edit.editing ? (
    <Input
      autoFocus
      data-project-item-title-editor
      aria-label={t('auto.components.TaskPage.16cba35bee', 'Title')}
      readOnly={edit.saving}
      value={edit.draft}
      onChange={(e) => edit.setDraft(e.target.value)}
      onBlur={(e) => runOnFieldLeave(e.currentTarget, () => void edit.commit())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          void edit.commit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          edit.cancel()
        }
      }}
      className="mt-1 h-8"
    />
  ) : (
    <button
      type="button"
      disabled={!editable}
      className="mt-1 text-left text-[15px] font-semibold leading-tight hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-80"
      onClick={edit.start}
    >
      {title ||
        t('auto.components.github.project.slug.dialog.SlugDialogBody.7c302f8174', 'Untitled')}
    </button>
  )
}
