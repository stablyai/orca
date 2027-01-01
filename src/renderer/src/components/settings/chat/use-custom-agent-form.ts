import { useContext, useEffect, useRef, useState } from 'react'
import { customAcpAgentIdFromName } from '#shared/acp/custom-acp-agents'
import { CustomAgentDirtyContext } from './CustomAgentFormParts'

type ParsedAgent<Agent> = { ok: true; data: Agent } | { ok: false; error: string }

/** One custom agent being added or edited: its draft, the ID made from the name, and saving. */
export function useCustomAgentForm<
  Agent extends { id: string },
  Form extends { id: string; name: string; idTouched: boolean }
>({
  initial,
  initialState,
  existingIds,
  parse,
  onSave,
  onClose,
  saveFailedText
}: {
  initial: Agent | null | undefined
  initialState: (initial: Agent | null | undefined) => Form
  existingIds: readonly string[]
  parse: (form: Form, derivedId: string, otherIds: readonly string[]) => ParsedAgent<Agent>
  onSave: (agent: Agent) => Promise<void> | void
  onClose: () => void
  saveFailedText: () => string
}) {
  const isEditing = Boolean(initial)
  const [form, setForm] = useState<Form>(() => initialState(initial))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const [initialForm] = useState(() => initialState(initial))
  const onDirtyChange = useContext(CustomAgentDirtyContext)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      onDirtyChange?.(false)
    }
  }, [onDirtyChange])
  useEffect(() => {
    const current = { ...form, idTouched: false }
    const baseline = { ...initialForm, idTouched: false }
    onDirtyChange?.(JSON.stringify(current) !== JSON.stringify(baseline))
  }, [form, initialForm, onDirtyChange])

  const otherIds = isEditing ? existingIds.filter((id) => id !== initial?.id) : existingIds
  const derivedId =
    isEditing || form.idTouched
      ? form.id.trim()
      : form.name.trim()
        ? customAcpAgentIdFromName(form.name, otherIds)
        : ''

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving) {
      return
    }
    const result = parse(form, derivedId, otherIds)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setError(null)
    setSaving(true)
    await Promise.resolve(onSave(result.data))
      .then(() => {
        if (mountedRef.current) {
          onClose()
        }
      })
      .catch((saveError: unknown) => {
        if (mountedRef.current) {
          setError(saveError instanceof Error ? saveError.message : saveFailedText())
        }
      })
      .finally(() => {
        if (mountedRef.current) {
          setSaving(false)
        }
      })
  }

  return { isEditing, form, setForm, derivedId, saving, error, handleSubmit }
}
