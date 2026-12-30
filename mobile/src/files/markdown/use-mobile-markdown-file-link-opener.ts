import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useFocusEffect } from 'expo-router'
import { isRuntimePathAbsolute } from '../../../../src/shared/file-access/cross-platform-path'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { translate } from '../../i18n/mobile-i18n'
import { splitFilePathLineSuffix } from '../../components/markdown/links/markdown-file-path-detection'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type {
  MobileFilePreviewHref,
  MobileFilePreviewRouteParams
} from '../preview/mobile-file-preview-route'
import { mobileMarkdownFileLink } from './mobile-markdown-file-link'
import { resolveMobileMarkdownHostFileLink } from './mobile-markdown-host-file-link'

function linkScopeKey(linkParams: MobileFilePreviewRouteParams | null): string {
  return linkParams
    ? `${linkParams.hostId}\0${linkParams.executionHost ?? ''}\0${linkParams.worktreeId}\0${linkParams.source ?? ''}\0${linkParams.relativePath ?? linkParams.absolutePath ?? ''}\0${linkParams.confined ?? ''}`
    : ''
}

/** Opens workspace-relative Markdown links directly and resolves host-absolute or cross-workspace links on the execution host. */
export function useMobileMarkdownFileLinkOpener({
  client,
  linkParams,
  pushPreviewRoute,
  onOpenFailed
}: {
  client: MobileFilePreviewRpcSender | null | undefined
  linkParams: MobileFilePreviewRouteParams | null
  pushPreviewRoute: (href: MobileFilePreviewHref) => void
  onOpenFailed: (message: string) => void
}): (pathText: string, anchor?: string) => void {
  const scopeKey = linkScopeKey(linkParams)
  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)
  const committedScopeRef = useRef({ scopeKey, client })
  const latestRef = useRef({ client, linkParams, pushPreviewRoute, onOpenFailed })

  // Invalidate in-flight resolutions synchronously on scope/client commit so a resolution settling
  // before passive effects cannot invoke the new scope's router.
  useLayoutEffect(() => {
    mountedRef.current = true
    if (
      committedScopeRef.current.scopeKey !== scopeKey ||
      committedScopeRef.current.client !== client
    ) {
      committedScopeRef.current = { scopeKey, client }
      requestSeqRef.current += 1
    }
    latestRef.current = { client, linkParams, pushPreviewRoute, onOpenFailed }
  }, [client, linkParams, pushPreviewRoute, onOpenFailed, scopeKey])

  useLayoutEffect(() => {
    return () => {
      mountedRef.current = false
      requestSeqRef.current += 1
    }
  }, [])

  // Hidden stack screens remain mounted; invalidate in-flight lookups on blur so late replies cannot push over a newer route.
  useFocusEffect(
    useCallback(
      () => () => {
        requestSeqRef.current += 1
      },
      []
    )
  )

  return useCallback((pathText: string, anchor?: string) => {
    const current = latestRef.current
    const params = current.linkParams
    const capturedScope = committedScopeRef.current.scopeKey
    const capturedClient = current.client
    if (!params) {
      current.onOpenFailed(translate('files.filePreviewScreen.openFailed', 'Unable to open file'))
      return
    }
    const directHref = mobileMarkdownFileLink(params, pathText, anchor)
    if (directHref) {
      requestSeqRef.current += 1
      current.pushPreviewRoute(directHref)
      return
    }
    if (params.confined === '1') {
      requestSeqRef.current += 1
      current.onOpenFailed(
        // Without a workspace path (a chat attachment), nothing says where the target is.
        params.relativePath
          ? translate('bots.items.link.fileOutside', "{{path}} isn't in this bot's folder", {
              path: pathText
            })
          : translate('files.markdownFileLink.openFailed', "Couldn't open {{path}}", {
              path: pathText
            })
      )
      return
    }
    if (!capturedClient) {
      current.onOpenFailed(
        translate('common.loadError.unreachable', "Couldn't reach your computer. Try again.")
      )
      return
    }
    const seq = ++requestSeqRef.current
    const isStillCurrent = (): boolean =>
      mountedRef.current &&
      seq === requestSeqRef.current &&
      committedScopeRef.current.scopeKey === capturedScope &&
      committedScopeRef.current.client === capturedClient

    const target = splitFilePathLineSuffix(pathText)
    const resolve = (rootRelative: boolean) =>
      resolveMobileMarkdownHostFileLink(capturedClient, params, { ...target, rootRelative, anchor })
    // GitHub reads `/docs/a.md` in a workspace document from the repository root, and so does desktop.
    // Without such a file the path stays one on the host's disk, so real absolute paths still open.
    const fromRepositoryRoot =
      params.source !== 'terminalArtifact' && params.relativePath && /^\/(?![\\/])/.test(pathText)
    const resolved = fromRepositoryRoot
      ? resolve(true).then(async (fromRoot) => {
          if (
            fromRoot.ok ||
            fromRoot.kind === 'directory' ||
            fromRoot.kind === 'timeout' ||
            !isStillCurrent()
          ) {
            return fromRoot
          }
          const fromDisk = await resolve(false)
          // A failed root lookup says more than a miss on the disk path.
          return fromDisk.ok || fromRoot.kind !== 'error' ? fromDisk : fromRoot
        })
      : resolve(false)
    void resolved.then(
      (result) => {
        if (!isStillCurrent()) {
          return
        }
        if (result.ok) {
          latestRef.current.pushPreviewRoute(result.href)
        } else {
          latestRef.current.onOpenFailed(result.message)
        }
      },
      () => {
        if (isStillCurrent()) {
          latestRef.current.onOpenFailed(
            translate('files.filePreviewScreen.openFailed', 'Unable to open file')
          )
        }
      }
    )
  }, [])
}

/** Session-tab variant: builds link params from an open Markdown tab's relative or external absolute path. */
export function useMobileSessionMarkdownFileLinkOpener({
  client,
  hostId,
  executionHost,
  worktreeId,
  documentPath,
  pushPreviewRoute,
  onOpenFailed
}: {
  client: MobileFilePreviewRpcSender | null | undefined
  hostId: string
  executionHost?: ExecutionHostId
  worktreeId: string
  documentPath: string | null | undefined
  pushPreviewRoute: (href: MobileFilePreviewHref) => void
  onOpenFailed: (message: string) => void
}): (pathText: string, anchor?: string) => void {
  const linkParams = useMemo<MobileFilePreviewRouteParams | null>(() => {
    if (!documentPath) {
      return null
    }
    return isRuntimePathAbsolute(documentPath)
      ? {
          hostId,
          executionHost,
          worktreeId,
          source: 'terminalArtifact',
          absolutePath: documentPath
        }
      : { hostId, executionHost, worktreeId, source: 'worktree', relativePath: documentPath }
  }, [documentPath, executionHost, hostId, worktreeId])

  return useMobileMarkdownFileLinkOpener({ client, linkParams, pushPreviewRoute, onOpenFailed })
}
