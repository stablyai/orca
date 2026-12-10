import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStore } from '@/store'
import type { RuntimeAccessGrant } from '../../../../../../shared/remote-runtime/host-catalog/runtime-access-grants'
import { Label } from '../../../ui/label'
import { RuntimeAccessGrantList } from './RuntimeAccessGrantList'
import { useTranslate } from '@/i18n/use-translate'
import { RuntimePairingGeneratorForm } from './RuntimePairingGeneratorForm'
import {
  sameProjectAccess,
  type RuntimeProjectAccess
} from '../../../../../../shared/remote-runtime/pairing/runtime-project-access'
import {
  isProjectAccessComplete,
  RuntimeProjectAccessPicker,
  shareableProjectsOf
} from './RuntimeProjectAccessPicker'
import {
  RUNTIME_PAIRING_LOOPBACK_ADDRESS,
  cacheGeneratedRuntimePairingLink,
  clearGeneratedRuntimePairingLink,
  followedRuntimePairingInterface,
  readRuntimePairingInterface,
  resolveAnotherDeviceAddress,
  runtimePairingLinkCache,
  runtimePairingReachForIntent,
  selectRuntimePairingIntent,
  type RuntimePairingIntent
} from './runtime-pairing-link-state'
import { useRuntimePairingLinkExpiry } from './use-runtime-pairing-link-expiry'
import { useRuntimePairingUrlCopy } from './use-runtime-pairing-url-copy'
import { appStoreActions } from '@/store/actions'
import { useRuntimePairingNetworkInterfaces } from './use-runtime-pairing-network-interfaces'

type RuntimePairingUrlGeneratorProps = {
  framed?: boolean
  showHeader?: boolean
  showGeneratorForm?: boolean
  runtimeAccessGrants: RuntimeAccessGrant[] | null
  loadRuntimeAccessGrants: () => Promise<void>
  onAccessGrantRevoked: (deviceId: string) => void
}

export function RuntimePairingUrlGenerator({
  framed = true,
  showHeader = true,
  showGeneratorForm = true,
  runtimeAccessGrants,
  loadRuntimeAccessGrants,
  onAccessGrantRevoked
}: RuntimePairingUrlGeneratorProps): React.JSX.Element {
  const t = useTranslate()
  const [selectedAddress, setSelectedAddress] = useState(runtimePairingLinkCache.selectedAddress)
  const [intent, setIntent] = useState<RuntimePairingIntent>(runtimePairingLinkCache.intent)
  const [generatedAddress, setGeneratedAddress] = useState<string | null>(
    runtimePairingLinkCache.generatedAddress
  )
  const [runtimePairingUrl, setRuntimePairingUrl] = useState<string | null>(
    runtimePairingLinkCache.runtimePairingUrl
  )
  const [webClientUrl, setWebClientUrl] = useState<string | null>(
    runtimePairingLinkCache.webClientUrl
  )
  const [runtimePairingDeviceId, setRuntimePairingDeviceId] = useState<string | null>(
    runtimePairingLinkCache.runtimePairingDeviceId
  )
  const [expiresAt, setExpiresAt] = useState(runtimePairingLinkCache.expiresAt)
  const [revokingGrantId, setRevokingGrantId] = useState<string | null>(null)
  const [isGeneratingPairing, setIsGeneratingPairing] = useState(false)
  const [projectAccess, setProjectAccess] = useState<RuntimeProjectAccess>(
    runtimePairingLinkCache.projectAccess
  )
  const [generatedProjectAccess, setGeneratedProjectAccess] = useState(
    runtimePairingLinkCache.generatedProjectAccess
  )
  const repos = useAppStore((state) => state.repos)
  const projects = useMemo(() => shareableProjectsOf(repos), [repos])
  const mountedRef = useMountedRef()
  const { networkInterfaces, refreshingNetworkInterfaces, loadNetworkInterfaces } =
    useRuntimePairingNetworkInterfaces(mountedRef)
  const { copiedTarget, copyGeneratedUrl, setContainerNode } = useRuntimePairingUrlCopy(mountedRef)
  const updateSettings = appStoreActions.updateSettings
  const chosenInterface = useAppStore((state) =>
    readRuntimePairingInterface(state.settings?.runtimePairingInterface)
  )

  useEffect(() => {
    if (intent !== 'another' || networkInterfaces.length === 0) {
      return
    }
    const nextAddress = resolveAnotherDeviceAddress(
      networkInterfaces,
      selectedAddress,
      chosenInterface
    )
    if (nextAddress !== selectedAddress) {
      runtimePairingLinkCache.selectedAddress = nextAddress
      setSelectedAddress(nextAddress)
      const followed = followedRuntimePairingInterface(
        networkInterfaces,
        nextAddress,
        chosenInterface
      )
      if (followed) {
        void updateSettings({ runtimePairingInterface: followed })
      }
    }
  }, [chosenInterface, intent, networkInterfaces, selectedAddress, updateSettings])

  const clearGeneratedUrls = (): void => {
    clearGeneratedRuntimePairingLink()
    if (mountedRef.current) {
      setRuntimePairingUrl(null)
      setWebClientUrl(null)
      setRuntimePairingDeviceId(null)
      setGeneratedAddress(null)
      setGeneratedProjectAccess(null)
      setExpiresAt(null)
    }
  }

  const generateRuntimePairingUrl = async (): Promise<void> => {
    const address = selectedAddress.trim()
    // Read once: the picker may change while the link is being made.
    const access = projectAccess
    runtimePairingLinkCache.selectedAddress = address
    setSelectedAddress(address)
    if (intent === 'custom') {
      runtimePairingLinkCache.customAddress = address
    }
    setIsGeneratingPairing(true)
    try {
      const result = await window.api.mobile.getRuntimePairingUrl({
        address,
        rotate: true,
        // Send declared reach with the address; loopback alone cannot distinguish local-only intent from a tunnel frontend.
        reach: runtimePairingReachForIntent(intent),
        projectAccess: access
      })
      if (!result.available) {
        clearGeneratedUrls()
        if (mountedRef.current) {
          // Prefer specific exposure guidance after widening failure, with generic fallback for other unavailable cases (STA-2370).
          toast.error(
            result.guidance ??
              t(
                'auto.components.settings.RuntimePairingUrlGenerator.2752126f3e',
                'Runtime pairing is unavailable.'
              )
          )
        }
        return
      }
      cacheGeneratedRuntimePairingLink({
        address,
        projectAccess: access,
        pairingUrl: result.pairingUrl,
        webClientUrl: result.webClientUrl,
        deviceId: result.deviceId,
        expiresAt: result.expiresAt ?? null
      })
      if (mountedRef.current) {
        setRuntimePairingUrl(result.pairingUrl)
        setWebClientUrl(result.webClientUrl)
        setRuntimePairingDeviceId(result.deviceId)
        setGeneratedAddress(address)
        setGeneratedProjectAccess(access)
        setExpiresAt(result.expiresAt ?? null)
      }
      await loadRuntimeAccessGrants()
      if (mountedRef.current) {
        toast.success(
          result.webClientUrl
            ? t(
                'auto.components.settings.RuntimePairingUrlGenerator.6dd594a507',
                'Generated web client URL.'
              )
            : t(
                'auto.components.settings.RuntimePairingUrlGenerator.11d5248e62',
                'Generated pairing URL.'
              )
        )
      }
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          error instanceof Error
            ? error.message
            : t(
                'auto.components.settings.RuntimePairingUrlGenerator.2ed55c841a',
                'Failed to generate pairing URL.'
              )
        )
      }
    } finally {
      if (mountedRef.current) {
        setIsGeneratingPairing(false)
      }
    }
  }

  const revokeRuntimeAccess = async (grant: RuntimeAccessGrant): Promise<void> => {
    setRevokingGrantId(grant.deviceId)
    try {
      const result = await window.api.mobile.revokeRuntimeAccess({ deviceId: grant.deviceId })
      if (!result.revoked) {
        if (mountedRef.current) {
          toast.error(
            t(
              'auto.components.settings.RuntimePairingUrlGenerator.d797f516b1',
              'Shared access was already revoked.'
            )
          )
        }
        await loadRuntimeAccessGrants()
        return
      }
      onAccessGrantRevoked(grant.deviceId)
      if (runtimePairingLinkCache.runtimePairingDeviceId === grant.deviceId) {
        clearGeneratedUrls()
      }
      if (mountedRef.current) {
        toast.success(
          t(
            'auto.components.settings.RuntimePairingUrlGenerator.9f8e037c4a',
            'Shared access revoked.'
          )
        )
      }
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          error instanceof Error
            ? error.message
            : t(
                'auto.components.settings.RuntimePairingUrlGenerator.e8d83f2b0f',
                'Failed to revoke shared access.'
              )
        )
      }
    } finally {
      if (mountedRef.current) {
        setRevokingGrantId(null)
      }
    }
  }

  const grantStatus =
    runtimePairingDeviceId === runtimePairingLinkCache.runtimePairingDeviceId
      ? runtimePairingLinkCache.grantStatus
      : 'unknown'
  const linkExpiry = useRuntimePairingLinkExpiry({
    expiresAt,
    used: grantStatus === 'used',
    onExpired: () => void loadRuntimeAccessGrants()
  })

  // The link's access as the host has it now (it can be edited below), else as it was made.
  const linkProjectAccess =
    runtimeAccessGrants?.find((grant) => grant.deviceId === runtimePairingDeviceId)
      ?.projectAccess ?? generatedProjectAccess
  const linkAccessIsCurrent =
    linkProjectAccess !== null && sameProjectAccess(linkProjectAccess, projectAccess)
  // A live link the form hides only because the picker now says something else.
  const staleAccessLink =
    linkProjectAccess !== null &&
    !linkAccessIsCurrent &&
    generatedAddress === selectedAddress &&
    grantStatus !== 'removed' &&
    linkExpiry?.kind !== 'expired'
  const handleAccessSaved = (deviceId: string, access: RuntimeProjectAccess | null): void => {
    // Keep the cached link in step, so a failed grant reload can't show stale access or a dead link.
    const isGeneratedLink = deviceId === runtimePairingLinkCache.runtimePairingDeviceId
    if (isGeneratedLink && access === null) {
      clearGeneratedUrls()
    } else if (isGeneratedLink && access) {
      runtimePairingLinkCache.generatedProjectAccess = access
      if (mountedRef.current) {
        setGeneratedProjectAccess(access)
      }
    }
    void loadRuntimeAccessGrants()
  }
  const updateProjectAccess = (access: RuntimeProjectAccess): void => {
    runtimePairingLinkCache.projectAccess = access
    setProjectAccess(access)
  }

  const containerClassName = framed
    ? 'space-y-3 rounded-lg border border-border/50 bg-muted/25 p-3'
    : 'space-y-4'
  const sharedAccessClassName = showGeneratorForm ? 'border-t border-border/40 pt-3' : ''

  const disconnectedInterface =
    intent === 'another' &&
    networkInterfaces.length > 0 &&
    chosenInterface?.address === selectedAddress &&
    !networkInterfaces.some((networkInterface) => networkInterface.address === selectedAddress)
      ? chosenInterface
      : null

  const updateSelectedAddress = (address: string): void => {
    runtimePairingLinkCache.selectedAddress = address
    setSelectedAddress(address)
    const pickedInterface =
      intent === 'another'
        ? networkInterfaces.find((networkInterface) => networkInterface.address === address)
        : undefined
    if (pickedInterface) {
      // Why: the top-ranked address is the default, so picking it clears the choice instead of pinning it.
      const nextChoice =
        pickedInterface === networkInterfaces[0] ? null : { name: pickedInterface.name, address }
      if (
        nextChoice?.name !== chosenInterface?.name ||
        nextChoice?.address !== chosenInterface?.address
      ) {
        void updateSettings({ runtimePairingInterface: nextChoice })
      }
    } else if (intent === 'another') {
      runtimePairingLinkCache.customAddress = address
      runtimePairingLinkCache.intent = 'custom'
      setIntent('custom')
    } else if (intent === 'custom') {
      runtimePairingLinkCache.customAddress = address
    }
  }

  const updateIntent = (nextIntent: RuntimePairingIntent): void => {
    setIntent(nextIntent)
    const nextAddress = selectRuntimePairingIntent(
      nextIntent,
      networkInterfaces,
      runtimePairingLinkCache.customAddress,
      chosenInterface
    )
    setSelectedAddress(nextAddress)
    const followed =
      nextIntent === 'another'
        ? followedRuntimePairingInterface(networkInterfaces, nextAddress, chosenInterface)
        : null
    if (followed) {
      void updateSettings({ runtimePairingInterface: followed })
    }
  }

  return (
    <div ref={setContainerNode} className={containerClassName}>
      {showHeader ? (
        <div className="space-y-1">
          <Label id="runtime-share-server-label">
            {t(
              'auto.components.settings.RuntimePairingUrlGenerator.f8500e134a',
              'Share this Orca server'
            )}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.RuntimePairingUrlGenerator.ff80904fc4',
              'Create a revocable access grant for browser or desktop clients.'
            )}
          </p>
        </div>
      ) : null}
      {showGeneratorForm ? (
        <RuntimePairingGeneratorForm
          intent={intent}
          loopbackAddress={RUNTIME_PAIRING_LOOPBACK_ADDRESS}
          networkInterfaces={networkInterfaces}
          disconnectedInterface={disconnectedInterface}
          selectedAddress={selectedAddress}
          refreshingNetworkInterfaces={refreshingNetworkInterfaces}
          isGeneratingPairing={isGeneratingPairing}
          webClientUrl={webClientUrl}
          runtimePairingUrl={runtimePairingUrl}
          copiedTarget={copiedTarget}
          generatedAddress={generatedAddress}
          generatedAccessIsCurrent={linkAccessIsCurrent}
          grantRemoved={grantStatus === 'removed'}
          linkExpiry={linkExpiry}
          projectAccessPicker={
            <>
              <RuntimeProjectAccessPicker
                idPrefix="runtime-pairing-projects"
                projects={projects}
                value={projectAccess}
                onChange={updateProjectAccess}
              />
              {staleAccessLink ? (
                <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
                  {t(
                    'auto.components.settings.RuntimePairingUrlGenerator.staleAccessCreate',
                    'What the link can reach changed. Create a new link with this access.'
                  )}
                </div>
              ) : null}
            </>
          }
          projectAccessComplete={isProjectAccessComplete(projectAccess)}
          onIntentChange={updateIntent}
          onSelectedAddressChange={updateSelectedAddress}
          onRefreshNetworkInterfaces={() => void loadNetworkInterfaces({ showToastOnError: true })}
          onGenerate={() => void generateRuntimePairingUrl()}
          onCopy={(target, value) => void copyGeneratedUrl(target, value)}
        />
      ) : null}

      {runtimeAccessGrants ? (
        <RuntimeAccessGrantList
          className={sharedAccessClassName}
          grants={runtimeAccessGrants}
          currentGrantId={runtimePairingDeviceId}
          isLoading={false}
          revokingGrantId={revokingGrantId}
          projects={projects}
          onAccessSaved={handleAccessSaved}
          onRevoke={(grant) => void revokeRuntimeAccess(grant)}
        />
      ) : null}
    </div>
  )
}
