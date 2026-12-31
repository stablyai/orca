import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import { displayBrowserUrl } from './browser-url'

/** The address field: the page's own address, or one just typed until the computer has it. */
export function useMobileBrowserAddress(url: string): {
  value: string
  setValue: Dispatch<SetStateAction<string>>
  focused: boolean
  setFocused: Dispatch<SetStateAction<boolean>>
  /** True while the page's address must not replace what the field holds. */
  keepsTypedRef: { readonly current: boolean }
  /** Go: the typed address stays in the field, to send again, unless `sent` resolves true. */
  submit: (sent: Promise<boolean>) => void
  /** The page opened, at `openedUrl` when the computer said where. */
  showPage: (openedUrl?: string) => void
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
  const page = useRef({ focused, url })
  const keepsTypedRef = useRef(false)
  const lastSubmit = useRef<Promise<boolean>>(undefined)
  useLayoutEffect(() => {
    page.current = { focused, url }
    keepsTypedRef.current = focused || unsent
  }, [focused, unsent, url])
  const showPage = useCallback((openedUrl?: string) => {
    // The next address may be in the field already.
    if (!page.current.focused) {
      setValue(displayBrowserUrl(openedUrl ?? page.current.url))
    }
  }, [])
  return {
    value,
    setValue,
    focused,
    setFocused,
    keepsTypedRef,
    submit: (sent) => {
      setUnsent(true)
      lastSubmit.current = sent
      void sent.then((arrived) => {
        if (arrived && lastSubmit.current === sent) {
          setUnsent(false)
        }
      })
    },
    showPage
  }
}
