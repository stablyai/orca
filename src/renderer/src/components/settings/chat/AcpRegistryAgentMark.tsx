import { useId, useState } from 'react'
import { BotAppLogo } from '@/components/bots/apps/BotAppRow'

function RegistryIconImage({
  src,
  fallback,
  size,
  monochrome = true
}: {
  src: string
  fallback: string
  size: 'sm' | 'md' | 'catalog' | 'lg'
  monochrome?: boolean
}): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  const filterId = useId()
  if (failed) {
    return (
      <span
        className={
          size === 'sm'
            ? 'text-3xs font-semibold'
            : size === 'lg'
              ? 'text-base font-semibold'
              : 'text-sm font-semibold'
        }
      >
        {fallback}
      </span>
    )
  }
  return (
    <span
      aria-hidden
      className={
        size === 'lg'
          ? 'relative inline-flex size-6.5 items-center justify-center'
          : size === 'sm'
            ? 'relative inline-flex size-3.5 items-center justify-center'
            : 'relative inline-flex size-5 items-center justify-center'
      }
    >
      {monochrome ? (
        <svg aria-hidden className="pointer-events-none absolute size-0" focusable="false">
          <defs>
            <filter id={filterId} colorInterpolationFilters="sRGB">
              <feFlood floodColor="currentColor" />
              <feComposite in2="SourceAlpha" operator="in" />
            </filter>
          </defs>
        </svg>
      ) : null}
      <img
        src={src}
        alt=""
        draggable={false}
        onError={() => setFailed(true)}
        className={
          monochrome ? 'size-full object-contain' : 'size-full rounded-[3px] object-contain'
        }
        style={monochrome ? { filter: `url(#${filterId})` } : undefined}
      />
    </span>
  )
}

/** Logo tile for an Official ACP Registry or custom agent inside catalog rows and setup steps. */
export function AcpRegistryAgentMark({
  name,
  icon,
  monochrome = true,
  size = 'catalog'
}: {
  name: string
  icon?: string
  monochrome?: boolean
  size?: 'sm' | 'md' | 'catalog' | 'lg'
}): React.JSX.Element {
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase() || '?'
  return (
    <BotAppLogo
      plain
      size={size}
      icon={
        icon ? (
          <RegistryIconImage
            key={icon}
            src={icon}
            fallback={initial}
            size={size}
            monochrome={monochrome}
          />
        ) : (
          <span
            className={
              size === 'sm'
                ? 'text-3xs font-semibold'
                : size === 'lg'
                  ? 'text-base font-semibold'
                  : 'text-sm font-semibold'
            }
          >
            {initial}
          </span>
        )
      }
    />
  )
}
