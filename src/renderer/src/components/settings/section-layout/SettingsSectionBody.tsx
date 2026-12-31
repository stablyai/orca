import { useEffect, useRef, useState, type ReactNode } from 'react'

// Later sections can start host queries on mount. Load them as their content approaches the view.
export function SettingsSectionBody({
  eager,
  headingId,
  className,
  children
}: {
  eager: boolean
  headingId: string
  className: string
  children: ReactNode
}): React.JSX.Element {
  const body = useRef<HTMLDivElement>(null)
  const [loaded, setLoaded] = useState(eager || typeof IntersectionObserver === 'undefined')
  if (eager && !loaded) {
    setLoaded(true)
  }
  useEffect(() => {
    const element = body.current
    if (loaded || !element) {
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setLoaded(true)
        }
      },
      { root: element.closest('.settings-content-scroll'), rootMargin: '256px 0px' }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [loaded])
  return (
    <div
      ref={body}
      className={className}
      role={loaded ? undefined : 'region'}
      aria-labelledby={loaded ? undefined : headingId}
      tabIndex={loaded ? undefined : 0}
      onFocus={loaded ? undefined : () => setLoaded(true)}
    >
      {loaded ? children : null}
    </div>
  )
}
