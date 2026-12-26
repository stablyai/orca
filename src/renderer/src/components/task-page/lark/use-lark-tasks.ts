import { useEffect, useState } from 'react'
import type {
  LarkError,
  LarkPage,
  LarkResult,
  LarkTaskData,
  LarkTaskRequest
} from '#shared/work-items/lark-tasks'

const profileKey = 'orca.lark.cliProfile'

export function getLarkProfile(): string {
  try {
    return localStorage.getItem(profileKey) ?? ''
  } catch {
    return ''
  }
}

export async function requestLark<T extends LarkTaskRequest>(
  request: T
): Promise<LarkResult<LarkTaskData[T['op']]>> {
  try {
    return await window.api.larkTasks.request({
      ...request,
      profile: localStorage.getItem(profileKey) || undefined
    })
  } catch {
    return { ok: false, errorCode: 'failed' }
  }
}

const status = { op: 'status' } as const

export function useLarkSession() {
  const { result, reload } = useLarkRead(status)
  const saveProfile = (profile: string) => {
    try {
      localStorage.setItem(profileKey, profile.trim())
      reload()
      return true
    } catch {
      return false
    }
  }
  return { result, reload, saveProfile }
}

export function useLarkRead<T extends LarkTaskRequest>(request: T | null) {
  const [version, setVersion] = useState(0)
  const [reply, setReply] = useState<{
    request: T
    version: number
    result: LarkResult<LarkTaskData[T['op']]>
  }>()
  useEffect(() => {
    if (!request) {
      return
    }
    let active = true
    void requestLark(request).then((result) => {
      if (active) {
        setReply({ request, version, result })
      }
    })
    return () => {
      active = false
    }
  }, [request, version])
  return {
    result: reply && reply.request === request && reply.version === version ? reply.result : null,
    reload: () => setVersion((n) => n + 1)
  }
}

// Each query, project, filter and section mounts its own keyed page reader.
export function useLarkPages<T extends { guid: string }>(
  fetchPage: (cursor?: string) => Promise<LarkResult<LarkPage<T>>>,
  delay = 0
) {
  const [items, setItems] = useState<T[]>([])
  const [cursor, setCursor] = useState<string>()
  const [error, setError] = useState<LarkError>()
  const [pending, setPending] = useState(true)
  useEffect(() => {
    if (!pending) {
      return
    }
    let active = true
    const timer = setTimeout(
      () => {
        void fetchPage(cursor).then((result) => {
          if (!active) {
            return
          }
          setPending(false)
          if (!result.ok) {
            setError(result.errorCode)
            return
          }
          setItems((old) => [
            ...new Map([...old, ...result.data.items].map((row) => [row.guid, row])).values()
          ])
          setCursor(result.data.cursor)
        })
      },
      cursor ? 0 : delay
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [cursor, fetchPage, pending, delay])

  return {
    items,
    cursor,
    pending,
    error,
    load: () => {
      setError(undefined)
      setPending(true)
    }
  }
}
