import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Keyboard, View, type HostInstance } from 'react-native'
import { useNavigationContainerRef, useRouter } from 'expo-router'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { BOTTOM_DRAWER_HIDE_DURATION_MS } from '../components/bottom-drawer/bottom-drawer-constants'
import { BottomDrawerModalHost } from '../components/bottom-drawer/bottom-drawer-modal-host'
import { hideDrawer, useDrawerPosition } from '../components/bottom-drawer/use-bottom-drawer-drag'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { HostProtocolGate } from '../components/host-connection/HostProtocolGate'
import { MobileDictationHostProvider } from '../dictation/mobile-dictation-host'
import { MobileDictationPillLayer } from '../dictation/MobileDictationPill'
import { homeComputerTitle } from '../home/workspaces/use-home-workspace-sections'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { hostPickerOptions } from '../host-catalog/selection/use-connected-host-picker'
import type { HostProfile } from '../host-catalog/host-profile'
import { saveLastLauncherHost } from './launcher/last-launcher-host'
import {
  LauncherFrameContext,
  useLauncherFrame,
  type LauncherFrame
} from './launcher/launcher-frame'
import { LauncherMachineMenu } from './launcher/LauncherMachineMenu'
import { LauncherMachineLabel } from './launcher/LauncherWhereRow'
import { forgetRestoredSource } from './launcher/launcher-restored-source'
import { moveLauncherDraft } from './launcher/move-launcher-draft'
import { launcherDraftField, useHasLauncherText } from './launcher/use-launcher-draft'
import { useLauncherMachines } from './launcher/use-launcher-machines'
import { useLauncherOpenHeight } from './launcher/use-launcher-text-lines'
import { NewWorkspaceLauncher } from './NewWorkspacePageScreen'
import { OpenHostListInstead } from './open-host-list-instead'
import type { ComposerSourceState } from './source-selection/use-composer-source-state'
import { useOpenSessionHref } from './sent/use-open-session-href'

function titleOf(hosts: readonly HostProfile[], id: string | null | undefined): string {
  const host = hosts.find((entry) => entry.id === id)
  return host ? homeComputerTitle(host) : ''
}

/** The app's launcher over whatever opened it: it starts on the last computer and picks another in place. */
export function NewWorkspaceOverlay({
  offered,
  overHost,
  resume,
  initialProject
}: {
  /** The computers it may start on. */
  offered: readonly string[]
  /** It covers a computer's screens, so what it starts opens there. */
  overHost: boolean
  /** Opened for no computer in particular, so it starts where the unsent text is. */
  resume: boolean
  /** Pre-selected project checkout (`checkout:[execHost,repoId]`) when launched from a project section. */
  initialProject?: string
}) {
  const t = useMobileTranslation()
  const router = useRouter()
  const container = useNavigationContainerRef()
  const { loaded, hosts, start, offline } = useLauncherMachines(offered, resume)
  const [picked, setPicked] = useState<string | null>(null)
  const hostId = picked ?? start
  const place = useMemo(() => {
    const places = new Map<string, string>()
    return {
      last: (id: string) => places.get(id) ?? '',
      onShown: (id: string, shown: string) => void places.set(id, shown)
    }
  }, [])
  const shownProject = useRef<string | null>(null)
  const [initial, setInitial] = useState<string | null>(() => initialProject ?? null)
  const [carried, setCarried] = useState<string | null>(null)
  const shownSource = useRef<ComposerSourceState | null>(null)
  const [carriedSource, setCarriedSource] = useState<ComposerSourceState | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [switching, setSwitching] = useState(false)
  const anchorRef = useRef<HostInstance>(null)
  const position = useDrawerPosition()
  const reducedMotion = useReduceMotion()
  const openSession = useOpenSessionHref()

  // No computer to start on would leave an invisible screen over Home.
  const [leavingSelection, setLeavingSelection] = useState(false)
  const nowhere = loaded && !hostId && !leavingSelection
  useEffect(() => {
    if (nowhere) {
      router.back()
    }
  }, [nowhere, router])

  const several = hosts.length > 1
  const label = titleOf(hosts, hostId)
  const pick = useCallback(
    async (next: string) => {
      if (!hostId || switching) {
        return
      }
      setSwitching(true)
      try {
        const moved = await moveLauncherDraft(
          hostId,
          next,
          (id) =>
            t('newWorkspace.launcher.filesStayed', 'The files are still on {{name}}.', {
              name: titleOf(hosts, id)
            }),
          shownProject.current,
          place.last(next)
        )
        if (moved === false) {
          Alert.alert(
            t(
              'newWorkspace.launcher.draftSaveFailed',
              'Couldn’t save draft changes. Check the workspace before sending again.'
            )
          )
          return
        }
        forgetRestoredSource(launcherDraftField(hostId, '').key)
        setInitial(null)
        setCarried(moved.project)
        setCarriedSource(shownSource.current)
        setPicked(next)
      } finally {
        setSwitching(false)
      }
    },
    [hostId, hosts, place, switching, t]
  )
  const machine = useMemo(() => {
    const options = hostPickerOptions(
      t,
      hosts.map((host) => ({ ...host, name: homeComputerTitle(host) }))
    )
    const named = options.map(({ value: id, label: name, subtitle }) => {
      const shared = options.some((other) => other.value !== id && other.label === name)
      return {
        id,
        here: id === hostId,
        label: name,
        detail: shared ? subtitle : undefined,
        offline: offline.has(id),
        onPick: () => void pick(id)
      }
    })
    return named.length > 1 && label
      ? {
          label,
          paired: named,
          open: menuOpen,
          switching,
          anchorRef,
          onOpen: () => setMenuOpen(true),
          onClose: () => setMenuOpen(false)
        }
      : null
  }, [offline, hostId, hosts, label, menuOpen, pick, switching, t])
  const onConsumeInitial = useCallback(() => setInitial(null), [])
  const project = useMemo(
    () => ({
      carried,
      initial,
      onConsumeInitial,
      onShown: (shown: string | null) => {
        shownProject.current = shown
      }
    }),
    [carried, initial, onConsumeInitial]
  )
  const source = useMemo(
    () => ({
      carried: carriedSource,
      onShown: (shown: ComposerSourceState) => {
        shownSource.current = shown
      }
    }),
    [carriedSource]
  )
  const frame = useMemo<LauncherFrame>(
    () => ({ position, machine, project, source, place }),
    [machine, place, position, project, source]
  )
  const selecting = !hostId || leavingSelection
  const pending = (
    <LauncherHold
      onClose={() => router.back()}
      onDismissChange={selecting ? setLeavingSelection : undefined}
    >
      <MobileStateView loading title={t('common.loading', 'Loading…')} />
    </LauncherHold>
  )

  const close = () => {
    Keyboard.dismiss()
    let left = false
    const leave = () => {
      if (!left) {
        left = true
        router.back()
      }
    }
    // A drag or a tap outside has already put the sheet away; a send hasn't.
    if (position.progress.value === 0) {
      leave()
      return
    }
    hideDrawer({ ...position, reducedMotion }, leave)
    // A touch that caught the sheet on its way out would otherwise keep it up.
    setTimeout(leave, 2 * BOTTOM_DRAWER_HIDE_DURATION_MS)
  }
  return (
    <LauncherFrameContext.Provider value={frame}>
      <MobileDictationHostProvider>
        {/* One Modal for every computer: the sheet stays up as the launcher moves between them. */}
        <BottomDrawerModalHost visible>
          {hostId ? <RememberUnsentText hostId={hostId} /> : null}
          {selecting ? (
            pending
          ) : (
            <HostProtocolGate
              hostId={hostId}
              pendingView={pending}
              blocked={
                several ? (
                  <LauncherHold onClose={() => router.back()}>
                    <MobileStateView
                      title={t(
                        'webShell.pageRouteUnavailable.updateMessage',
                        'This screen needs a newer Orca on your phone or on {{host}}.',
                        { host: label }
                      )}
                      action={{
                        label: t('common.open', 'Open'),
                        onPress: () => router.replace(`/h/${encodeURIComponent(hostId)}`)
                      }}
                    />
                  </LauncherHold>
                ) : (
                  <OpenHostListInstead hostId={hostId} />
                )
              }
            >
              <RememberHost hostId={hostId} />
              <NewWorkspaceLauncher
                key={hostId}
                hostId={hostId}
                closesOnSend
                onClose={close}
                onOpenSession={
                  overHost
                    ? (href) => {
                        // Expo queues Back. Wait for the list to be focused before targeting its document.
                        const currentRoute = (): { key: string } | undefined =>
                          container.getCurrentRoute()
                        const overlayKey = currentRoute()?.key
                        const unsubscribe = container.addListener('state', () => {
                          const current = currentRoute()
                          if (current && current.key !== overlayKey) {
                            unsubscribe()
                            openSession(href)
                          }
                        })
                        router.back()
                      }
                    : undefined
                }
              />
            </HostProtocolGate>
          )}
        </BottomDrawerModalHost>
        <MobileDictationPillLayer />
      </MobileDictationHostProvider>
    </LauncherFrameContext.Provider>
  )
}

/** The next opening has to find the text, even if this computer never answers. */
function RememberUnsentText({ hostId }: { hostId: string }) {
  const unsent = useHasLauncherText(hostId)
  useEffect(() => {
    if (unsent) {
      saveLastLauncherHost(hostId)
    }
  }, [hostId, unsent])
  return null
}

/** Otherwise only a computer the launcher works on is started on next time. */
function RememberHost({ hostId }: { hostId: string }) {
  const { statusReadable, statusRefreshed } = useHostProtocolGates()
  useEffect(() => {
    if (statusReadable && statusRefreshed) {
      saveLastLauncherHost(hostId)
    }
  }, [hostId, statusReadable, statusRefreshed])
  return null
}

/** The sheet at the launcher's height, with the computer still there to change. */
function LauncherHold({
  onClose,
  onDismissChange,
  children
}: {
  onClose: () => void
  onDismissChange?: (dismissing: boolean) => void
  children: ReactNode
}) {
  const frame = useLauncherFrame()
  return (
    <>
      <BottomDrawer
        visible
        dismissible={!frame?.machine?.switching}
        interactive={!frame?.machine?.switching}
        onClose={onClose}
        onDismissChange={onDismissChange}
        position={frame?.position}
      >
        <View style={{ minHeight: useLauncherOpenHeight() }}>
          <LauncherMachineLabel />
          {children}
        </View>
      </BottomDrawer>
      <LauncherMachineMenu />
    </>
  )
}
