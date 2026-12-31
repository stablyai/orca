import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type {
  InfisicalConnectionResult,
  InfisicalMachineAuthStatus
} from '#shared/project/secrets/project-secret-types'
import type { RpcParams } from '#shared/rpc-contract/rpc-params-catalog.generated'
import { machineTokenError, type MachineAction } from './ProjectInfisicalConnectionFields'
import { type initialInfisicalFields, validInfisicalInstance } from './ProjectInfisicalScopeFields'

type InfisicalConnection = RpcParams<'project.verifyInfisicalAuth'>['connection']
export type MachineChange = Extract<InfisicalConnection, { mode: 'machine' }>['change']
export type VerifyInfisicalConnection = (
  connection: InfisicalConnection,
  background: boolean,
  signal: AbortSignal
) => Promise<InfisicalConnectionResult>

export function useInfisicalConnection(
  initial: ReturnType<typeof initialInfisicalFields>,
  machineStatus: InfisicalMachineAuthStatus | undefined,
  onVerify: VerifyInfisicalConnection | undefined
) {
  const [discovered, setDiscovered] = useState('')
  const [choices, setChoices] = useState<string[]>()
  const [result, setResult] = useState<InfisicalConnectionResult>()
  const [verifying, setVerifying] = useState(false)
  const [tokenEdited, setTokenEdited] = useState(false)
  const initialAction =
    machineStatus?.source === 'stored'
      ? machineStatus.storedInactive
        ? 'replace'
        : 'keep'
      : machineStatus?.source !== 'none' && machineStatus?.environmentAvailable
        ? 'environment'
        : 'replace'
  const [machineAction, setMachineAction] = useState<MachineAction>(initialAction)
  const desiredDomain =
    machineStatus?.storedDomain ?? machineStatus?.environmentDomain ?? 'https://app.infisical.com'
  const initialDomain = validInfisicalInstance(desiredDomain, machineStatus?.trustedDomain)
    ? desiredDomain
    : ''
  const [domain, setDomain] = useState(initialDomain)
  const tokenInput = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const controller = useRef<AbortController | null>(null)
  function clearVerification(pendingOnly = false) {
    if (pendingOnly && !controller.current) {
      return
    }
    sequence.current++
    controller.current?.abort()
    controller.current = null
    setVerifying(false)
    setResult(undefined)
  }
  function changeMachineDomain(next: string): void {
    clearVerification()
    setDomain(next)
    if (tokenInput.current) {
      tokenInput.current.value = ''
    }
    setTokenEdited(false)
  }
  function machineChange(): MachineChange {
    return machineAction === 'replace'
      ? { action: 'replace', domain, token: tokenInput.current?.value ?? '' }
      : { action: machineAction }
  }
  async function verify(
    connection: InfisicalConnection,
    options?: { background?: boolean; manual?: boolean }
  ) {
    if (!onVerify || (options?.manual && controller.current)) {
      return
    }
    const status = machineTokenError(connection.mode === 'machine' ? connection.change : undefined)
    if (status) {
      clearVerification()
      setResult({ status })
      return
    }
    const id = ++sequence.current
    controller.current?.abort()
    controller.current = new AbortController()
    if (connection.mode === 'cli-session' && !connection.profile) {
      setDiscovered('')
    }
    setResult(undefined)
    setVerifying(true)
    let next: InfisicalConnectionResult
    try {
      next = await onVerify(connection, Boolean(options?.background), controller.current.signal)
    } catch {
      next = { status: 'unavailable' }
    }
    if (sequence.current !== id) {
      return
    }
    controller.current = null
    setResult(next)
    setVerifying(false)
    if (connection.mode === 'cli-session') {
      setDiscovered(next.profile ?? '')
      if (next.profiles) {
        setChoices(next.profiles)
      }
    }
  }
  const discoverOnOpen = useEffectEvent(() => {
    if (initial.mode === 'cli-session') {
      verify({ mode: 'cli-session', profile: initial.profile || undefined }, { background: true })
    }
  })
  const cancelOnClose = useEffectEvent(() => {
    sequence.current++
    controller.current?.abort()
    controller.current = null
  })
  useEffect(() => {
    discoverOnOpen()
    return () => cancelOnClose()
  }, [])

  return {
    discovered,
    choices,
    result,
    setResult,
    verifying,
    tokenEdited,
    setTokenEdited,
    initialAction,
    initialDomain,
    machineAction,
    setMachineAction,
    domain,
    changeMachineDomain,
    tokenInput,
    clearVerification,
    machineChange,
    verify
  }
}
