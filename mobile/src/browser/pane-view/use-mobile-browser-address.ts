import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { displayBrowserUrl } from './browser-url'

/** The address field: the page's own address, or one just typed until the computer has it. */
export function useMobileBrowserAddress(url: string): {
  value: string
  setValue: Dispatch<SetStateAction<string>>
  focused: boolean
  setFocused: Dispatch<SetStateAction<boolean>>
  focusedRef: { readonly current: boolean }
  /** True while the page's address must not replace what the field holds. */
  keepsTypedRef: { readonly current: boolean }
  /** Go: the typed address stays in the field, to send again, unless `sent` resolves true. */
  submit: (sent: Promise<boolean>) => void
} {
  const [value, setValue] = useState(displayBrowserUrl(url))
  const [focused, setFocused] = useState(false)
  const [unsent, setUnsent] = useState(false)
  const [seen, setSeen] = useState({ focused, url })
  if (seen.focused !== focused || seen.url !== url) {
    setSeen({ focused, url })
    const moved = seen.url !== url
    if (!focused && (moved || !unsent)) {
      setValue(displayBrowserUrl(url))
    }
    if (focused || moved) {
      setUnsent(false)
    }
  }
  const focusedRef = useRef(false)
  const keepsTypedRef = useRef(false)
  useLayoutEffect(() => {
    focusedRef.current = focused
    keepsTypedRef.current = focused || unsent
  }, [focused, unsent])
  return {
    value,
    setValue,
    focused,
    setFocused,
    focusedRef,
    keepsTypedRef,
    submit: (sent) => {
      setUnsent(true)
      void sent.then((arrived) => {
        if (arrived) {
          setUnsent(false)
        }
      })
    }
  }
}
