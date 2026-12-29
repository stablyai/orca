import { AlertCircle } from 'lucide-react'
import type { DocPreviewNetworkBlocked } from '../../../../../shared/document-preview/doc-preview-scheme'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { joinDocPreviewNamedItems } from './doc-preview-named-list'

export type DocPreviewBlockedRequests = Pick<
  DocPreviewNetworkBlocked,
  'count' | 'hosts' | 'hostCount'
>

function networkBlockedSentence(
  blocked: DocPreviewBlockedRequests,
  t: Translate = translate
): string {
  const hosts = joinDocPreviewNamedItems(
    blocked.hosts,
    'auto.components.editor.HtmlDocPreview.networkBlockedNotice_other',
    (named, count) =>
      t(
        'auto.components.editor.HtmlDocPreview.networkBlockedHostsOverflow',
        '{{hosts}}, and {{count}} more',
        { hosts: named, count }
      ),
    blocked.hostCount
  )
  return t(
    'auto.components.editor.HtmlDocPreview.networkBlockedNotice',
    'Blocked {{count}} requests to {{hosts}}. Previews load only workspace files, so parts of this page may not work.',
    {
      count: blocked.count,
      hosts,
      defaultValue_one:
        'Blocked {{count}} request to {{hosts}}. Previews load only workspace files, so parts of this page may not work.'
    }
  )
}

export function DocPreviewNetworkBlockedBanner({
  blocked,
  onOpenExternally
}: {
  blocked: DocPreviewBlockedRequests
  onOpenExternally: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const sentence = networkBlockedSentence(blocked, t)
  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1 text-xs" role="status">
      <AlertCircle className="size-3.5 shrink-0 text-muted-foreground" />
      {/* The title lists every host, for when the sentence names only three. */}
      <span
        className="line-clamp-3 min-w-0 flex-1 break-words text-muted-foreground"
        title={[sentence, ...blocked.hosts].join('\n')}
      >
        {sentence}
      </span>
      <Button type="button" variant="ghost" size="xs" onClick={onOpenExternally}>
        {t('auto.components.editor.HtmlDocPreview.openInSystemBrowser', 'Open in system browser')}
      </Button>
    </div>
  )
}
