import { useEffect, useState } from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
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
          if (!selected) {
            setListing(result)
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

  const files = listing?.files ?? []
  return (
    <section className="min-w-0 space-y-2 border-t border-border pt-4">
      {files.length ? (
        <Select
          value={selected ?? files[0]}
          onValueChange={(path) => {
            if (path !== (selected ?? files[0])) {
              setContent(undefined)
              setSelected(path)
            }
          }}
        >
          <SelectTrigger
            className="w-full min-w-0"
            aria-label={t('auto.components.skills.SkillDetailDialog.file', 'Preview file')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {files.map((file) => (
              <SelectItem key={file} value={file} className="break-all">
                {file}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {listing?.limited ? (
        <p className="text-xs text-muted-foreground">
          {t('auto.components.skills.SkillDetailDialog.limited', 'Some files could not be listed.')}
        </p>
      ) : null}
      {content ? (
        <pre
          tabIndex={0}
          className="scrollbar-sleek max-h-[32vh] select-text overflow-auto rounded-md border border-border bg-muted/50 p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-words"
        >
          {content}
        </pre>
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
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
    </section>
  )
}
