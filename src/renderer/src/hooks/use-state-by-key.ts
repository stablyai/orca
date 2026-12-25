import { useCallback, useState } from 'react'

/** One value per key. Each setter writes the key it was rendered with, so late async work cannot reach another key. */
export function useStateByKey<T>(key: string, initial: T): [T, (value: T) => void] {
  const [values, setValues] = useState<ReadonlyMap<string, T>>(() => new Map())
  const setValue = useCallback(
    (value: T) =>
      setValues((current) => {
        const next = new Map(current)
        if (value === initial) {
          next.delete(key)
        } else {
          next.set(key, value)
        }
        return next
      }),
    [initial, key]
  )
  return [values.get(key) ?? initial, setValue]
}
