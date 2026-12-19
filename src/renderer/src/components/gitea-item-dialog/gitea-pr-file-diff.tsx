import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { giteaApiFor } from '@/runtime/repository-gitea/gitea-owner-api'
import { scoped } from './gitea-pr-request-scope'
import { DiffEditor } from '@monaco-editor/react'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { detectLanguage } from '../../../../shared/editor-language/editor-language-detect'
import { cn } from '@/lib/class-names'
import { GiteaPrLineComments } from '@/components/gitea-item-dialog/gitea-pr-line-comments'
import type {
  GiteaPRFile,
  GiteaPRFileContents,
  GiteaPRReviewComment
} from '../../../../shared/gitea/gitea-types'
import type { GiteaIssueScope } from '@/store/slices/gitea/gitea'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { giteaStatusLabel } from './gitea-status-label'

type GiteaPrFileDiffProps = {
  file: GiteaPRFile
  scope: GiteaIssueScope
  baseSha: string
  headSha: string
  isDark: boolean
  sideBySide: boolean
  reviewComments: GiteaPRReviewComment[]
  onAddReviewComment: (path: string, line: number, body: string) => Promise<boolean>
}

function GiteaPrFileDiffContent({
  file,
  scope,
  baseSha,
  headSha,
  isDark,
  sideBySide,
  reviewComments,
  onAddReviewComment
}: GiteaPrFileDiffProps): React.JSX.Element {
  const t = useTranslate()
  const [contents, setContents] = useState<GiteaPRFileContents | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const requestRef = useRef(0)

  const load = useCallback(() => {
    requestRef.current += 1
    const requestId = requestRef.current
    void giteaApiFor(scope)
      .prFileContents({
        ...scoped(scope, {}),
        path: file.path,
        oldPath: file.oldPath,
        status: file.status,
        baseSha,
        headSha
      })
      .then((result) => {
        if (requestId === requestRef.current) {
          setContents(result)
        }
      })
      .catch(() => {
        // Why: surface the failure instead of silently leaving an empty diff.
        if (requestId === requestRef.current) {
          setContents(null)
          setError(true)
          toast.error(
            translate('auto.components.gitea.pr.file.diff.f1a2b3c4d5', 'Failed to load file diff.')
          )
        }
      })
      .finally(() => {
        if (requestId === requestRef.current) {
          setLoading(false)
        }
      })
  }, [file.path, file.oldPath, file.status, scope, baseSha, headSha])

  useEffect(() => {
    load()
  }, [load])

  const isBinary = Boolean(contents?.originalIsBinary || contents?.modifiedIsBinary)

  return (
    <div className="overflow-hidden rounded-md border border-border/50">
      <div className="flex items-center gap-2 border-b border-border/50 bg-muted/40 px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
          {file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ` : ''}
          {file.path}
        </span>
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {giteaStatusLabel(file.status)}
        </span>
        {file.additions > 0 ? (
          <span className="shrink-0 text-[11px] text-status-success">+{file.additions}</span>
        ) : null}
        {file.deletions > 0 ? (
          <span className="shrink-0 text-[11px] text-destructive">−{file.deletions}</span>
        ) : null}
      </div>
      <div className={cn('h-[420px]', isBinary && 'h-auto')}>
        {loading ? (
          <div className="flex h-[420px] items-center justify-center text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />
          </div>
        ) : error ? (
          <div className="flex h-[420px] flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
            <span>
              {t('auto.components.gitea.pr.file.diff.f1a2b3c4d5', 'Failed to load file diff.')}
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setLoading(true)
                setError(false)
                load()
              }}
            >
              {t('auto.components.gitea.pr.file.diff.e6f7a8b9c0', 'Retry')}
            </Button>
          </div>
        ) : isBinary ? (
          <p className="px-3 py-4 text-sm text-muted-foreground">
            {t('auto.components.gitea.pr.file.diff.81e07de6a5', 'Binary file not shown.')}
          </p>
        ) : (
          <DiffEditor
            height="420px"
            language={detectLanguage(file.path)}
            original={contents?.original ?? ''}
            modified={contents?.modified ?? ''}
            theme={isDark ? 'vs-dark' : 'vs'}
            options={{
              readOnly: true,
              originalEditable: false,
              renderSideBySide: sideBySide,
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              lineNumbers: 'on',
              automaticLayout: true,
              renderOverviewRuler: false,
              hideUnchangedRegions: { enabled: true }
            }}
          />
        )}
      </div>
      <GiteaPrLineComments
        comments={reviewComments}
        onAdd={(line, body) => onAddReviewComment(file.path, line, body)}
      />
    </div>
  )
}

// Large PRs list up to 1,000 files; each diff reads two blobs and builds a Monaco editor only once near view.
function useNearViewport(): [React.RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement | null>(null)
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const node = ref.current
    if (near || !node) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true)
          observer.disconnect()
        }
      },
      { rootMargin: '400px 0px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [near])
  return [ref, near]
}

export function GiteaPrFileDiff(props: GiteaPrFileDiffProps): React.JSX.Element {
  const [ref, near] = useNearViewport()
  if (!near) {
    return <div ref={ref} className="h-[452px] rounded-md border border-border/50" />
  }
  return (
    <GiteaPrFileDiffContent
      key={`${props.file.path}:${props.baseSha}:${props.headSha}:${JSON.stringify(props.scope)}`}
      {...props}
    />
  )
}
