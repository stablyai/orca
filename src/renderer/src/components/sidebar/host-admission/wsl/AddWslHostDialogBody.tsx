import { useEffect, useState } from 'react'
import { AddWslHostFormPanel } from './AddWslHostFormPanel'
import { canAddWslDistro, wslHostAddRequest } from './wsl-host-distro-model'
import { useWslDistroList } from './use-wsl-distro-list'
import { useWslHostServerFilesMissing } from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { wslHostAddRefusalMessage } from '@/runtime/hosts/wsl/wsl-host-failure-text'
import { wslHostAddProgressMessage } from './add-wsl-host-progress-text'
import { addWslHostDistro } from '@/runtime/hosts/wsl/add-wsl-host-distro'
import { WslHostSetAsideDialog } from '../../../wsl-host-set-aside/WslHostSetAsideDialog'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { runWithFinally } from '@/lib/run-with-finally'

export function AddWslHostDialogBody({
  initialDistro,
  adding,
  onAddingChange,
  onAdded,
  onCancel
}: {
  /** A distro already picked elsewhere (Add host › WSL distro). */
  initialDistro?: string
  adding: boolean
  onAddingChange: (adding: boolean) => void
  onAdded: () => void
  onCancel: () => void
}): React.JSX.Element {
  const serverFilesMissing = useWslHostServerFilesMissing()
  // Missing server files prevent adding any distro, so avoid listing through wsl.exe.
  const list = useWslDistroList(!serverFilesMissing)
  const distros = list.distros
  const [chosenDistro, setChosenDistro] = useState(initialDistro ?? '')
  const [error, setError] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<Extract<WslHostAddResult, { ok: false }> | null>(null)
  const [addingDistro, setAddingDistro] = useState<string | null>(null)
  const [leftoverDistro, setLeftoverDistro] = useState<string | null>(null)
  const [confirmingSetAside, setConfirmingSetAside] = useState(false)
  const [wait, setWait] = useState<string | null>(null)
  // Keep an addable pick or the sole addable distro; never silently choose among several.
  const addable = distros.filter(canAddWslDistro)
  const selectedDistro = addable.some((distro) => distro.name === chosenDistro)
    ? chosenDistro
    : addable.length === 1
      ? addable[0].name
      : ''
  if (confirmingSetAside && leftoverDistro !== selectedDistro) {
    // A list refresh took the distro away; confirming would act on another one.
    setConfirmingSetAside(false)
  }

  // Main names what a long Add waits for (e.g. another install's lock) instead of a bare spinner.
  // Every window hears every Add's progress; only this dialog's distro may change its text.
  useEffect(() => {
    if (!adding || addingDistro === null) {
      return
    }
    return window.api.runtimeEnvironments?.wslHosts?.onAddProgress?.((progress) => {
      if (progress.distro.toLowerCase() === addingDistro.toLowerCase()) {
        setWait(wslHostAddProgressMessage(progress))
      }
    })
  }, [adding, addingDistro])

  const add = async (setAsideLeftovers = false): Promise<void> => {
    const selected = distros.find((distro) => distro.name === selectedDistro)
    if (!selected || !canAddWslDistro(selected)) {
      return
    }
    setError(null)
    setRefusal(null)
    setLeftoverDistro(null)
    setWait(null)
    setAddingDistro(selected.name)
    onAddingChange(true)
    await runWithFinally(
      async () => {
        try {
          const result = await addWslHostDistro({
            ...wslHostAddRequest(selected),
            ...(setAsideLeftovers ? { setAsideLeftovers } : {})
          })
          if (!result.ok) {
            setError(wslHostAddRefusalMessage(result))
            setRefusal(result)
            setLeftoverDistro(result.leftoverServerFiles ? selected.name : null)
            if (result.kind === 'distro-stopped') {
              // It stopped after the list was read; the fresh state turns the button into Start and add.
              list.refresh()
            }
            return
          }
          onAdded()
        } catch (cause) {
          setError(readIpcErrorDetail(cause) ?? String(cause))
        }
      },
      () => onAddingChange(false)
    )
  }

  return (
    <>
      <AddWslHostFormPanel
        distros={distros}
        loading={list.loading}
        refreshing={list.refreshing}
        selectedDistro={selectedDistro}
        error={error ?? list.error}
        refusal={error ? refusal : null}
        adding={adding}
        addingDetail={adding ? wait : null}
        serverFilesMissing={serverFilesMissing}
        onSelectDistro={(name) => {
          setChosenDistro(name)
          setError(null)
          setRefusal(null)
        }}
        onRefresh={list.refresh}
        onSubmit={() => void add()}
        onSetAside={
          leftoverDistro !== null && leftoverDistro === selectedDistro
            ? () => setConfirmingSetAside(true)
            : null
        }
        onCancel={onCancel}
      />
      <WslHostSetAsideDialog
        distro={confirmingSetAside ? leftoverDistro : null}
        onOpenChange={setConfirmingSetAside}
        onConfirm={() => {
          setConfirmingSetAside(false)
          void add(true)
        }}
      />
    </>
  )
}
