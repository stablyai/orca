import { useEffect, useState } from 'react'
import { SkillFileTree } from './SkillFileTree'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SkillFilePreview } from '../../../../../shared/skills/discovery/skills'

export function SkillFilePreviewPanel({
  skillId,
  target
}: {
  skillId: string
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const [listing, setListing] = useState<SkillFilePreview>()
  const [selected, setSelected] = useState<string>()
  const [content, setContent] = useState<string | null>()
  useEffect(() => {
    const controller = new AbortController()
    void callRuntimeRpc<SkillFilePreview>(
      target,
      'skills.previewFile',
      { skillId, relativePath: selected },
      { signal: controller.signal }
    )
      .then((result) => {
        if (!controller.signal.aborted) {
          if (result.files?.length) {
            setListing(result)
            if (selected && !result.files.includes(selected)) {
              setSelected(undefined)
              return
            }
          }
          setContent(result.content)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setContent(null)
        }
      })
    return () => controller.abort()
  }, [target, skillId, selected])

  const files = listing?.files
  const current = selected ?? files?.[0] ?? 'SKILL.md'
  return (
    <section className="grid min-h-0 min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)] border-t border-border md:grid-cols-[minmax(12rem,24%)_minmax(0,1fr)] md:grid-rows-1">
      {files?.length ? (
        <SkillFileTree
          files={files}
          selected={current}
          onSelect={(path) => {
            if (path !== current) {
              setContent(undefined)
              setSelected(path)
            }
          }}
        />
      ) : null}
      <div
        className={
          files?.length
            ? 'flex min-h-0 min-w-0 flex-col'
            : 'col-span-full row-span-full flex min-h-0 min-w-0 flex-col'
        }
      >
        <div className="flex min-w-0 items-center justify-between gap-3 border-b border-border px-4 py-2.5 text-xs">
          <span
            className="scrollbar-sleek max-h-16 select-text overflow-y-auto font-mono break-all"
            title={current}
          >
            {current}
          </span>
          <span className="shrink-0 text-muted-foreground">
            {t('auto.components.skills.SkillDetailDialog.readOnly', 'Read only')}
          </span>
        </div>
        {listing?.limited ? (
          <p className="px-4 pt-2 text-xs text-muted-foreground">
            {t(
              'auto.components.skills.SkillDetailDialog.limited',
              'Some files could not be listed.'
            )}
          </p>
        ) : null}
        {content ? (
          <pre
            key={current}
            aria-label={current}
            tabIndex={0}
            className="scrollbar-sleek min-h-0 flex-1 select-text overflow-auto p-4 font-mono text-sm leading-6 whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {content}
          </pre>
        ) : (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            {content === undefined
              ? t('auto.components.skills.SkillDetailDialog.loading', 'Loading preview…')
              : content === ''
                ? t('auto.components.skills.SkillDetailDialog.empty', 'Empty file')
                : t(
                    'auto.components.skills.SkillDetailDialog.unavailable',
                    'Preview unavailable. Only UTF-8 text files up to 1 MiB are supported.'
                  )}
          </p>
        )}
      </div>
    </section>
  )
}
