import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { shellRunsGeneration } from '../host-gates/mobile-web-shell-gates'
import { fetchAndStageGeneration } from '../generations/generation-download'
import type { ActiveGeneration, GenerationStore } from '../generations/generation-store'
import { generationDirectoryPath } from '../generations/generation-store-file-system'
import { routeViewOf } from '../routing/page-route-policy'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { runRpcOperation } from '../../transport/rpc/rpc-operation'
import { fetchMobileWebBundle } from '../../transport/web-bundle/mobile-web-bundle-fetch'
import { mobileWebBundleManifestRead } from '../../transport/web-bundle/mobile-web-bundle-operations'
import type { MobileWebBundleManifestReply } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import { mustDrawFirst, slotToWrite, type AppPageRecord } from './app-page-record'
import { isPageKeyTrusted, isPageSigned, validSignatures } from './page-signature'
import { APP_PAGE_SLOT_KEY, type AppPageSlot } from './app-page-slot-keys'

export type AppPageGeneration = {
  readonly buildId: string
  readonly directory: string
  readonly routeGrants: readonly string[]
  /** Its files as the store knows them, for the computers' own screens. */
  readonly active: ActiveGeneration
}

/** A connected computer, asked for the page it serves. */
export type AppPageSource = { readonly hostId: string; readonly client: RpcClient }

type Manifest = ActiveGeneration['manifest']
type Offer = {
  readonly client: RpcClient
  readonly opened: MobileWebBundleManifestReply
  readonly manifest: Manifest
}

type Store = Pick<
  GenerationStore,
  'readActiveGeneration' | 'openReusableAssets' | 'stageGeneration' | 'commitGeneration'
>

function draws(manifest: Manifest, pathname: string): boolean {
  return (
    isPageKeyTrusted(manifest) &&
    shellRunsGeneration(manifest) &&
    routeViewOf(manifest.app?.routes, pathname).pageRoutes.includes(pathname)
  )
}

/** `active` as the page of the app screen at `pathname`; null when it does not draw that screen. */
export function appPageOf(active: ActiveGeneration, pathname: string): AppPageGeneration | null {
  return draws(active.manifest, pathname)
    ? {
        buildId: active.buildId,
        directory: generationDirectoryPath(active.directory),
        routeGrants: routeViewOf(active.manifest.app?.routes, pathname).routeGrants,
        active
      }
    : null
}

/** The page `record` names, if it is whole on disk and this app can still run it. */
export async function openRecordedAppPage(
  store: Store,
  record: AppPageRecord,
  pathname: string
): Promise<AppPageGeneration | null> {
  if (record.slot === null) {
    return null
  }
  const active = await store.readActiveGeneration(APP_PAGE_SLOT_KEY[record.slot]).catch(() => null)
  return active !== null && active.buildId === record.buildId ? appPageOf(active, pathname) : null
}

type Answer = { readonly source: AppPageSource; readonly offer: Offer | null }

/** Null when the computer could not be asked; one that answers without a page has no offer. */
async function ask(source: AppPageSource): Promise<Answer | null> {
  try {
    const opened = await runRpcOperation(source.client, mobileWebBundleManifestRead, null)
    return {
      source,
      offer: opened && { client: source.client, opened, manifest: opened.manifest }
    }
  } catch {
    return null
  }
}

/**
 * Fetches the newest page any of `sources` serves into the slot not on screen, to be opened later. Files
 * the phone already holds are copied. Nothing is installed when the record already names the best one, or
 * while the only slot free holds the last page that drew.
 * The record can move meanwhile, so the caller puts the answer into the one it has by then.
 */
export async function installNewestAppPage(
  store: Store,
  record: AppPageRecord,
  /** The slot whose page is on screen, which must not be written; null when none is. */
  shown: AppPageSlot | null,
  sources: readonly AppPageSource[],
  pathname: string,
  signal?: AbortSignal
): Promise<{
  readonly installed: { readonly slot: AppPageSlot; readonly buildId: string } | null
  /** The computers that need not be asked again. */
  readonly answered: readonly AppPageSource[]
}> {
  if (mustDrawFirst(record, shown)) {
    return { installed: null, answered: [] }
  }
  const answers = (await Promise.all(sources.map(ask))).filter((answer) => answer !== null)
  const answered = answers.map(({ source }) => source)
  const offers = answers.flatMap(({ offer }) =>
    offer !== null &&
    !record.refused.includes(offer.manifest.buildId) &&
    draws(offer.manifest, pathname)
      ? [offer]
      : []
  )
  const inSlot =
    record.slot === null
      ? null
      : await store.readActiveGeneration(APP_PAGE_SLOT_KEY[record.slot]).catch(() => null)
  // A launch that ended mid-update leaves a build the record does not know; it is offered again like any other.
  const held =
    inSlot !== null && inSlot.buildId === record.buildId && isPageSigned(inSlot.manifest)
      ? inSlot
      : null
  const isHeld = ({ manifest }: Offer): boolean => manifest.buildId === held?.buildId
  // Its signature was checked when it was put in place, but not for another version a computer may claim.
  const isVerified = ({ manifest }: Offer): boolean =>
    held !== null &&
    manifest.buildId === held.buildId &&
    compareVersion(manifest, held.manifest) === 0
  // Ties keep the page already held, then the caller's order, so two computers on one version never take turns.
  const newest = [...offers]
    .sort(
      (left, right) =>
        compareVersion(right.manifest, left.manifest) ||
        Number(isHeld(right)) - Number(isHeld(left))
    )
    .find((offer) => isVerified(offer) || isPageSigned(offer.manifest))
  if (
    newest === undefined ||
    isHeld(newest) ||
    // Never back to an older page: a computer that has not updated must not undo one that has.
    (held !== null && compareVersion(newest.manifest, held.manifest) < 0)
  ) {
    return { installed: null, answered }
  }
  const { client, manifest, opened } = newest
  const slot = slotToWrite(record, shown)
  const key = APP_PAGE_SLOT_KEY[slot]
  const staged = await fetchAndStageGeneration({
    store,
    hostKey: key,
    manifest,
    signal,
    fetch: async (reusable) => {
      // It is shown for every computer, so its own languages must come with it.
      const files = await fetchMobileWebBundle({
        client,
        opened,
        reusable,
        signal,
        asAppPage: true
      })
      // Later launches go by the key ids alone, so an entry that did not verify must not be kept.
      return {
        ...files,
        manifest: { ...files.manifest, signatures: validSignatures(files.manifest) }
      }
    }
  })
  await store.commitGeneration(staged)
  return { installed: { slot, buildId: manifest.buildId }, answered }
}

function compareVersion(left: Manifest, right: Manifest): number {
  return compareAppVersions(left.desktopVersion ?? '0.0.0', right.desktopVersion ?? '0.0.0')
}
