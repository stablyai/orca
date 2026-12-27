import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  ArtifactCloudOperation,
  ArtifactListItem,
  ArtifactUpdateSource
} from '#shared/artifacts/artifacts'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import { artifactAccountIdentity } from './useArtifactPagination'

const LOCAL_RUNTIME = { kind: 'local' } as const

type MenuKind = 'context' | 'dropdown'

type Lookup = {
  item: ArtifactListItem
  kind: MenuKind
  identity: string
  source?: ArtifactUpdateSource | null
}

function matchesRow(lookup: Lookup | null, item: ArtifactListItem): lookup is Lookup {
  return lookup?.item.artifact.slug === item.artifact.slug && lookup.item.shareUrl === item.shareUrl
}

export type ArtifactUpdateMenu = {
  onOpenChange: (item: ArtifactListItem, open: boolean, kind: MenuKind) => void
  disabledReason: (item: ArtifactListItem) => string | undefined
  select: (item: ArtifactListItem) => void
}

export function useArtifactUpdate({
  accountIdentity,
  blocked,
  deleteArtifacts,
  replaceArtifact,
  restoreFocus
}: {
  accountIdentity: string | null
  blocked: boolean
  deleteArtifacts: (items: readonly ArtifactListItem[]) => Promise<boolean>
  replaceArtifact: (identity: string, item: ArtifactListItem) => void
  restoreFocus: () => void
}) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const activeLookup = useRef<Lookup | null>(null)
  const mutation = useRef<AbortController | null>(null)
  const [lookup, setLookup] = useState<Lookup | null>(null)
  const [owner, setOwner] = useState<string | null>(null)
  const mutating = owner !== null && owner === accountIdentity

  const isCurrent = (identity: string): boolean =>
    artifactAccountIdentity(useAppStore.getState().orcaProfileAuthStatus) === identity

  useEffect(() => {
    return () => {
      activeLookup.current = null
      mutation.current?.abort()
      mutation.current = null
      setOwner(null)
    }
  }, [accountIdentity])

  const resolve = async (item: ArtifactListItem, open: boolean, kind: MenuKind): Promise<void> => {
    if (!open) {
      if (activeLookup.current?.kind === kind && matchesRow(activeLookup.current, item)) {
        activeLookup.current = null
        setLookup(null)
      }
      return
    }
    if (!accountIdentity || !isCurrent(accountIdentity) || blocked) {
      return
    }
    const request: Lookup = { item, identity: accountIdentity, kind }
    activeLookup.current = request
    setLookup(request)
    let source: ArtifactUpdateSource | null = null
    const { slug } = item.artifact
    const { shareUrl } = item
    try {
      const result = await callRuntimeRpc(LOCAL_RUNTIME, 'artifacts.resolveUpdateSource', {
        slug,
        shareUrl
      })
      if (
        result.status === 'ok' &&
        result.value?.slug === slug &&
        result.value.shareUrl === shareUrl
      ) {
        source = result.value
      }
    } catch {
      // Lookup failure is an unavailable source, not a page load error.
    }
    if (isCurrent(request.identity) && activeLookup.current === request) {
      const resolved = { ...request, source }
      activeLookup.current = resolved
      setLookup(resolved)
    }
  }

  // Reserve before either confirmation. Disabling buttons alone would leave a second gesture
  // before the next render free to start another mutation (including a bulk or drawer delete).
  const runMutation = async <T>(
    run: (signal: AbortSignal) => Promise<T>
  ): Promise<T | undefined> => {
    if (mutation.current || !accountIdentity || !isCurrent(accountIdentity)) {
      return undefined
    }
    const controller = new AbortController()
    mutation.current = controller
    setOwner(accountIdentity)
    return run(controller.signal).finally(() => {
      if (mutation.current === controller) {
        mutation.current = null
        setOwner(null)
      }
    })
  }

  const update = async (
    source: ArtifactUpdateSource,
    identity: string,
    signal: AbortSignal
  ): Promise<void> => {
    const stillCurrent = (): boolean => !signal.aborted && isCurrent(identity)
    const failed = t('auto.components.artifacts.updateFailed', 'Could not update shared content')
    const approved = await confirm({
      title: t('auto.components.artifacts.updateTitle', 'Update shared content?'),
      description: t(
        'auto.components.artifacts.updateDescription',
        'Anyone with this link will see the saved file. Unsaved changes won’t be included.\n\nSaved file: {{source}}\nPublic link: {{link}}',
        { source: source.sourceKey, link: source.shareUrl }
      ),
      descriptionClassName: 'whitespace-pre-line wrap-anywhere',
      confirmLabel: t('auto.components.artifacts.updateSharedContent', 'Update shared content'),
      initialFocus: 'cancel',
      ignoresOpeningGesture: 'buttons',
      signal
    })
    if (!approved || !stillCurrent()) {
      return
    }
    let result: ArtifactCloudOperation<ArtifactListItem>
    try {
      result = await callRuntimeRpc(LOCAL_RUNTIME, 'artifacts.updateSelected', source)
    } catch {
      if (stillCurrent()) {
        toast.error(failed, {
          description: t(
            'auto.components.artifacts.updateRetry',
            'Refresh the list and check that the saved file is still available before trying again.'
          )
        })
      }
      return
    }
    if (!stillCurrent()) {
      return
    }
    if (result.status !== 'ok') {
      toast.error(failed, {
        description:
          result.status === 'unconfigured'
            ? result.message
            : t('auto.components.artifacts.updateReconnect', 'Sign in to Orca again and retry.')
      })
      return
    }
    toast.success(t('auto.components.artifacts.updateSucceeded', 'Shared content updated'))
    replaceArtifact(identity, result.value)
  }

  const menu: ArtifactUpdateMenu = {
    onOpenChange: (item, open, kind) => void resolve(item, open, kind),
    disabledReason: (item) => {
      if (mutating) {
        return t('auto.components.artifacts.updateBusy', 'An artifact action is in progress.')
      }
      if (blocked) {
        return t('auto.components.artifacts.updateBlocked', 'Artifact sharing is disabled.')
      }
      if (
        !matchesRow(lookup, item) ||
        lookup.identity !== accountIdentity ||
        lookup.source === undefined
      ) {
        return t('auto.components.artifacts.updateChecking', 'Checking for the saved file…')
      }
      return lookup.source === null
        ? t('auto.components.artifacts.updateUnavailable', 'The saved local file is unavailable.')
        : undefined
    },
    select: (item) => {
      const selection = activeLookup.current
      const source = selection?.source
      if (!blocked && matchesRow(selection, item) && source && isCurrent(selection.identity)) {
        void runMutation((signal) =>
          update(source, selection.identity, signal).finally(() => {
            if (!signal.aborted && isCurrent(selection.identity)) {
              restoreFocus()
            }
          })
        )
      }
    }
  }
  return {
    menu,
    mutating,
    deleteWithUpdateGuard: async (items: readonly ArtifactListItem[]): Promise<boolean> =>
      (await runMutation(() => deleteArtifacts(items))) ?? false
  }
}
