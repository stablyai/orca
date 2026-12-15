import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { EMPTY_FORM, type EditingTarget } from '../../../ssh-host-form/ssh-target-draft'
import type { SshConfigHostSummary } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { parseHostAccessLink } from '../../../../../../shared/remote-runtime/pairing/remote-pairing-address'
import {
  translateHostAccessLinkError,
  translateRemotePairingFailureDescription
} from '@/lib/remote-pairing/remote-pairing-copy'
import { AddRemoteHostSshConfigPicker } from './AddRemoteHostSshConfigPicker'
import { AddRemoteHostSshFormPanel } from './AddRemoteHostSshFormPanel'
import { AddRemoteHostServerFormPanel } from './AddRemoteHostServerFormPanel'
import { AddWslHostDialogBody } from '../wsl/AddWslHostDialogBody'
import { remoteServerPairingFailureMessage } from '@/lib/remote-pairing/remote-server-pairing-error-copy'
import {
  addAllSshConfigHostsToTopo,
  loadSshConfigHostsForPicker,
  prefillFormFromSshConfigHost,
  saveNewSshHostFromForm
} from './add-remote-host-ssh-actions'
import { runWithFinally } from '@/lib/run-with-finally'
<<<<<<< HEAD
import { useDeviceApprovalWait } from '../../../runtime-access/use-device-approval-wait'
import { DeviceApprovalWaitingNotice } from '../../../runtime-access/DeviceApprovalWaitingNotice'
=======
import { appStoreActions } from '@/store/actions'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32

export type AddRemoteHostMode = 'ssh' | 'server' | 'wsl'

export type AddRemoteHostDialogProps = {
  mode: AddRemoteHostMode | null
  onOpenChange: (mode: AddRemoteHostMode | null) => void
  /** Mode 'wsl': the distro picked before the dialog opened. */
  wslDistro?: string
}

type SshDialogView = 'form' | 'config-picker'

export function AddRemoteHostDialog({
  mode,
  onOpenChange,
  wslDistro
}: AddRemoteHostDialogProps): React.JSX.Element {
  const t = useTranslate()
  const open = mode !== null
  // Latch non-null mode so the closing animation cannot flash SSH fields after mode clears.
  const [renderMode, setRenderMode] = useState<AddRemoteHostMode>(mode ?? 'ssh')
  if (mode !== null && mode !== renderMode) {
    setRenderMode(mode)
  }
  const [sshForm, setSshForm] = useState<EditingTarget>(EMPTY_FORM)
  const [sshView, setSshView] = useState<SshDialogView>('form')
  const [configHosts, setConfigHosts] = useState<SshConfigHostSummary[]>([])
  const [configHostCount, setConfigHostCount] = useState(0)
  const [newConfigHostCount, setNewConfigHostCount] = useState(0)
  const [configHostMatchesTruncated, setConfigHostMatchesTruncated] = useState(false)
  const [isLoadingConfigHosts, setIsLoadingConfigHosts] = useState(false)
  const [resolvingConfigAlias, setResolvingConfigAlias] = useState<string | null>(null)
  const [isBulkImporting, setIsBulkImporting] = useState(false)
  const [configHostsError, setConfigHostsError] = useState<string | null>(null)
  const [preferAdvancedOpen, setPreferAdvancedOpen] = useState(false)
  const [configFilledAlias, setConfigFilledAlias] = useState<string | null>(null)
  const [serverName, setServerName] = useState('')
  const [pairingCode, setPairingCode] = useState('')
  const [allowLoopback, setAllowLoopback] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const approvalWait = useDeviceApprovalWait()
  const configSearchGeneration = useRef(0)
  const configSearchQuery = useRef('')
  const configResolveGeneration = useRef(0)
  const parsedServerLink = useMemo(() => parseHostAccessLink(pairingCode), [pairingCode])
  const serverFormCanSubmit =
    serverName.trim() !== '' &&
    parsedServerLink.ok &&
    (parsedServerLink.value.endpointKind !== 'loopback' || allowLoopback)
  const setSshTargetsMetadata = appStoreActions.setSshTargetsMetadata
  const recordSshRepoReadoptions = appStoreActions.recordSshRepoReadoptions
  const setRuntimeEnvironments = appStoreActions.setRuntimeEnvironments
  const readRuntimeHostStatusSnapshots = appStoreActions.readRuntimeHostStatusSnapshots
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  const busy = isSaving || isBulkImporting || resolvingConfigAlias !== null

  // Invalidate pending resolution when navigation makes its form obsolete.
  const invalidatePendingConfigResolve = () => {
    configResolveGeneration.current += 1
    setResolvingConfigAlias(null)
  }

  const reset = () => {
    setSshForm(EMPTY_FORM)
    setSshView('form')
    setConfigHosts([])
    setConfigHostCount(0)
    setNewConfigHostCount(0)
    setConfigHostMatchesTruncated(false)
    setConfigHostsError(null)
    configSearchQuery.current = ''
    invalidatePendingConfigResolve()
    setPreferAdvancedOpen(false)
    setConfigFilledAlias(null)
    setIsBulkImporting(false)
    setServerName('')
    setPairingCode('')
    setAllowLoopback(false)
  }

  const close = () => {
    // A stuck resolve must not block closing; reset invalidates it.
    if ((isSaving && approvalWait.approvalCode === null) || isBulkImporting) {
      return
    }
    approvalWait.stop()
    reset()
    onOpenChange(null)
  }

  const saveSshHost = async () => {
    setIsSaving(true)
    await runWithFinally(
      async () => {
        const outcome = await saveNewSshHostFromForm({
          form: sshForm,
          ssh: window.api.ssh,
          recordSshRepoReadoptions,
          setSshTargetsMetadata,
          recordFeatureInteraction
        })
        if (outcome === 'saved') {
          reset()
          onOpenChange(null)
        }
      },
      () => setIsSaving(false)
    )
  }

  const loadSshConfigHosts = async (query = '', options?: { refresh?: boolean }) => {
    configSearchQuery.current = query
    const generation = configSearchGeneration.current + 1
    configSearchGeneration.current = generation
    setIsLoadingConfigHosts(true)
    setConfigHostsError(null)
    const result = await loadSshConfigHostsForPicker(window.api.ssh, {
      query,
      ...(options?.refresh ? { refresh: true } : {})
    })
    if (generation !== configSearchGeneration.current) {
      return
    }
    if (result.ok) {
      setConfigHosts(result.result.hosts)
      setConfigHostCount(result.result.totalHostCount)
      setNewConfigHostCount(result.result.newHostCount)
      setConfigHostMatchesTruncated(result.result.hasMore)
    } else {
      setConfigHosts([])
      setConfigHostsError(result.error)
    }
    setIsLoadingConfigHosts(false)
  }

  const openSshConfigPicker = async () => {
    setSshView('config-picker')
    // Refresh SSH config on open; filtering reuses that parse.
    await loadSshConfigHosts('', { refresh: true })
  }

  const leaveSshConfigPicker = () => {
    invalidatePendingConfigResolve()
    setSshView('form')
  }

  const selectSshConfigHost = async (host: SshConfigHostSummary) => {
    const generation = configResolveGeneration.current + 1
    configResolveGeneration.current = generation
    setResolvingConfigAlias(host.alias)
    // Earlier slow selections must not overwrite the latest chosen host.
    const isStale = () => generation !== configResolveGeneration.current
    let resolved: Awaited<ReturnType<typeof prefillFormFromSshConfigHost>>
    try {
      resolved = await prefillFormFromSshConfigHost(host, window.api.ssh)
    } catch (error) {
      if (isStale()) {
        return
      }
      setResolvingConfigAlias(null)
      toast.error(
        error instanceof Error
          ? error.message
          : t(
              'auto.components.sidebar.AddRemoteHostDialog.sshConfigPickerResolveFailed',
              'Failed to resolve that SSH config host.'
            )
      )
      return
    }
    if (isStale()) {
      return
    }
    setResolvingConfigAlias(null)
    if (!resolved) {
      toast.error(
        t(
          'auto.components.sidebar.AddRemoteHostDialog.sshConfigPickerResolveFailed',
          'Failed to resolve that SSH config host.'
        )
      )
      return
    }
    const { form, preferAdvancedOpen: openAdvanced } = resolved
    setSshForm(form)
    setPreferAdvancedOpen(openAdvanced)
    setConfigFilledAlias(host.alias)
    setSshView('form')
    recordFeatureInteraction('ssh')
    toast.success(
      t(
        'auto.components.sidebar.AddRemoteHostDialog.sshConfigPickerFilled',
        'Filled from {{value0}}. Review and Save.',
        { value0: host.alias }
      )
    )
  }

  const addAllConfigHostsToTopo = async () => {
    setIsBulkImporting(true)
    await runWithFinally(
      async () => {
        const result = await addAllSshConfigHostsToTopo({
          ssh: window.api.ssh,
          recordSshRepoReadoptions,
          setSshTargetsMetadata,
          recordFeatureInteraction
        })
        if (result.kind === 'added') {
          reset()
          onOpenChange(null)
          return
        }
        if (result.kind === 'already-synced') {
          // Reuse the loader to retain filtering and generation guards against in-flight searches.
          await loadSshConfigHosts(configSearchQuery.current)
        }
      },
      () => setIsBulkImporting(false)
    )
  }

  const saveRemoteServer = async () => {
    const trimmedName = serverName.trim()
    const trimmedPairingCode = pairingCode.trim()
    if (!trimmedName || !trimmedPairingCode) {
      toast.error(
        t(
          'auto.components.sidebar.AddRemoteHostDialog.serverFieldsRequired',
          'Server name and pairing code are required.'
        )
      )
      return
    }
    if (!parsedServerLink.ok) {
      toast.error(translateHostAccessLinkError(parsedServerLink.kind))
      return
    }
    if (parsedServerLink.value.endpointKind === 'loopback' && !allowLoopback) {
      toast.error(
        t(
          'auto.components.sidebar.AddRemoteHostDialog.loopbackBlocked',
          'Enable the SSH tunnel override or create a new link using the other host’s Tailscale or LAN address.'
        )
      )
      return
    }

    setIsSaving(true)
    await runWithFinally(
      async () => {
        try {
          const result = await approvalWait.run(() =>
            window.api.runtimeEnvironments.verifyAndAddFromPairingCode({
              name: trimmedName,
              pairingCode: trimmedPairingCode,
              allowLoopback
            })
          )
          if (!result) {
            return
          }
          if (!result.ok) {
            toast.error(
              result.kind === 'environment-save-failed'
                ? remoteServerPairingFailureMessage(result)
                : translateRemotePairingFailureDescription(
                    result.kind,
                    parsedServerLink.value.displayEndpoint
                  )
            )
            return
          }
          const environments = await window.api.runtimeEnvironments.list()
          setRuntimeEnvironments(environments)
          await readRuntimeHostStatusSnapshots()
          toast.success(
            result.updatedExisting
              ? t(
                  'auto.components.sidebar.AddRemoteHostDialog.serverAlreadyPaired',
                  'This server is already paired as {{value0}}; updated its connection.',
                  { value0: result.environment.name }
                )
              : t('auto.components.sidebar.AddRemoteHostDialog.serverSaved', 'Remote server added.')
          )
          reset()
          onOpenChange(null)
        } catch (error) {
          toast.error(
            error instanceof Error
              ? error.message
              : t(
                  'auto.components.sidebar.AddRemoteHostDialog.serverSaveFailed',
                  'Failed to add remote server.'
                )
          )
        }
      },
      () => setIsSaving(false)
    )
  }

  const showSshConfigPicker = renderMode === 'ssh' && sshView === 'config-picker'

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          close()
        }
      }}
    >
      <DialogContent
        className={
          showSshConfigPicker
            ? 'flex max-h-[min(90vh,560px)] flex-col gap-0 overflow-hidden sm:max-w-xl'
            : 'scrollbar-sleek max-h-[min(90vh,560px)] overflow-y-auto sm:max-w-xl'
        }
      >
        {showSshConfigPicker ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <AddRemoteHostSshConfigPicker
              hosts={configHosts}
              totalHostCount={configHostCount}
              newHostCount={newConfigHostCount}
              matchesTruncated={configHostMatchesTruncated}
              isLoading={isLoadingConfigHosts}
              isBulkImporting={isBulkImporting}
              resolvingAlias={resolvingConfigAlias}
              loadError={configHostsError}
              onSelect={(host) => void selectSshConfigHost(host)}
              onQueryChange={(query) => void loadSshConfigHosts(query)}
              onRetry={() => void loadSshConfigHosts(configSearchQuery.current, { refresh: true })}
              onBack={leaveSshConfigPicker}
              onAddAllToTopo={() => void addAllConfigHostsToTopo()}
            />
          </div>
        ) : renderMode === 'wsl' ? (
          <AddWslHostDialogBody
            key={wslDistro}
            initialDistro={wslDistro}
            adding={isSaving}
            onAddingChange={setIsSaving}
            onAdded={() => {
              reset()
              onOpenChange(null)
            }}
            onCancel={close}
          />
        ) : renderMode === 'ssh' ? (
          <AddRemoteHostSshFormPanel
            form={sshForm}
            disabled={busy}
            preferAdvancedOpen={preferAdvancedOpen}
            configIdentityAlias={configFilledAlias}
            onFormChange={setSshForm}
            onSubmit={() => void saveSshHost()}
            onCancel={close}
            onFillFromConfig={() => void openSshConfigPicker()}
          />
        ) : (
          <>
            {approvalWait.approvalCode ? (
              <DeviceApprovalWaitingNotice
                approvalCode={approvalWait.approvalCode}
                onCancel={approvalWait.stop}
              />
            ) : null}
            <AddRemoteHostServerFormPanel
              name={serverName}
              pairingCode={pairingCode}
              parsedLink={parsedServerLink}
              allowLoopback={allowLoopback}
              disabled={busy}
              canSubmit={serverFormCanSubmit}
              onNameChange={setServerName}
              onPairingCodeChange={(value) => {
                setPairingCode(value)
                setAllowLoopback(false)
              }}
              onAllowLoopbackChange={setAllowLoopback}
              onSubmit={() => void saveRemoteServer()}
              onCancel={close}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
