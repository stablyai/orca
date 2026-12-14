import { useTranslate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { DiffLineCounts } from '../../../right-sidebar/source-control/listing/diff-line-counts'
import NativeChatDiffCardBody from './NativeChatDiffCardBody'
import { nativeChatToolRowVerb } from '../lines/native-chat-tool-line-label'

export default function TurnDiffPanel({
  patches
}: {
  patches: NonNullable<OpenFile['turnPatches']>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-sleek bg-editor-surface">
      {patches.map(({ patch, order }) => (
        <section key={order}>
          <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-editor-surface px-3 py-2 text-xs text-muted-foreground">
            <span>{nativeChatToolRowVerb(patch.changeKind, t)}</span>
            {patch.oldPath && (
              <span className="truncate line-through" title={patch.oldPath}>
                {patch.oldPath}
              </span>
            )}
            <span
              className="min-w-0 flex-1 truncate font-mono text-foreground"
              dir="rtl"
              title={patch.path}
            >
              <bdi>{patch.path}</bdi>
            </span>
            <DiffLineCounts added={patch.added} removed={patch.removed} />
            {patch.truncated && (
              <span>{t('components.native-chat.tool.diffTruncated', 'Diff truncated')}</span>
            )}
          </div>
          <NativeChatDiffCardBody file={patch} inPane />
        </section>
      ))}
    </div>
  )
}
