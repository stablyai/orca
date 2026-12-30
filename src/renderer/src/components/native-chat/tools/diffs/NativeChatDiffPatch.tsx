import { Suspense } from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { cn } from '@/lib/class-names'
import type { NativeChatEditFile } from '#shared/native-chat/tools/native-chat-edit-model'
import { NativeChatDiffCardBody } from './native-chat-diff-card-body-preload'
import { NativeChatDiffView } from './NativeChatDiffView'

/** A file's changed lines. `flush` draws them right under their row, without a box of their own. */
export function NativeChatDiffPatch({
  file,
  flush = false
}: {
  file: NativeChatEditFile
  flush?: boolean
}): React.JSX.Element {
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="native-chat.diff-card-body"
      surface="terminal-workbench"
      resetKey={file.path}
      fallback={() => (
        <div className={cn('mt-1 max-h-72 overflow-auto scrollbar-sleek', !flush && 'ml-6')}>
          <NativeChatDiffView
            flush={flush}
            lines={file.lines.map((line) =>
              line.kind === 'gap'
                ? { kind: 'meta', text: '⋯' }
                : { kind: line.kind, text: line.text }
            )}
          />
        </div>
      )}
    >
      <Suspense fallback={null}>
        <NativeChatDiffCardBody file={file} flush={flush} />
      </Suspense>
    </RecoverableRenderErrorBoundary>
  )
}
