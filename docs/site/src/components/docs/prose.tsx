import type { ReactNode } from 'react'
import Image from 'next/image'
import { cn } from '@/lib/class-names'
import { AutoplayClip } from '@/components/AutoplayClip'

export function Prose({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'text-[15px] leading-relaxed text-foreground/75',
        '[&_h2]:mb-3 [&_h2]:mt-10 [&_h2]:scroll-mt-28 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-foreground md:[&_h2]:scroll-mt-24',
        '[&_h3]:mb-2 [&_h3]:mt-7 [&_h3]:scroll-mt-28 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-foreground/90 md:[&_h3]:scroll-mt-24',
        '[&_h4]:mb-1.5 [&_h4]:mt-5 [&_h4]:scroll-mt-28 [&_h4]:text-sm [&_h4]:font-semibold [&_h4]:text-foreground/90 md:[&_h4]:scroll-mt-24',
        '[&_p]:my-4',
        '[&_ul]:my-4 [&_ul]:ml-5 [&_ul]:list-disc [&_ul]:space-y-1.5',
        '[&_ol]:my-4 [&_ol]:ml-5 [&_ol]:list-decimal [&_ol]:space-y-1.5',
        '[&_li]:marker:text-muted-foreground',
        '[&_a]:text-foreground [&_a]:underline [&_a]:decoration-foreground/30 [&_a]:underline-offset-4 [&_a:hover]:decoration-foreground/70',
        '[&_:is(h2,h3,h4)_a]:no-underline [&_:is(h2,h3,h4)_a:hover]:underline',
        '[&_code]:rounded [&_code]:border [&_code]:border-border [&_code]:bg-muted/80 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[13px] [&_code]:text-foreground/90',
        '[&_pre]:my-5 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:bg-card [&_pre]:p-4 [&_pre]:font-mono [&_pre]:text-[13px]',
        '[&_figure_pre]:my-0 [&_figure_pre]:rounded-none [&_figure_pre]:border-0 [&_figure_pre]:bg-transparent [&_figure_pre]:px-4 [&_figure_pre]:py-3.5',
        '[&_pre_code]:border-0 [&_pre_code]:bg-transparent [&_pre_code]:p-0',
        '[&_strong]:font-semibold [&_strong]:text-foreground',
        '[&_hr]:my-10 [&_hr]:border-border',
        '[&_blockquote]:my-5 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground',
        '[&_table]:my-6 [&_table]:block [&_table]:w-full [&_table]:max-w-full [&_table]:border-collapse [&_table]:overflow-x-auto [&_table]:text-sm',
        '[&_th]:border-b [&_th]:border-border [&_th]:py-2 [&_th]:pr-4 [&_th]:text-left [&_th]:font-semibold [&_th]:text-foreground',
        '[&_td]:border-b [&_td]:border-border/60 [&_td]:py-2 [&_td]:pr-4 [&_td]:align-top',
        '[&_img]:h-auto [&_img]:max-w-full',
        className
      )}
    >
      {children}
    </div>
  )
}

export function Callout({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <aside className="my-6 rounded-lg border border-border bg-card p-4 text-sm text-card-foreground/85 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0">
      {title && <div className="mb-1 font-semibold text-foreground">{title}</div>}
      {children}
    </aside>
  )
}

function ZoomableImage({
  src,
  alt,
  width,
  height
}: {
  src: string
  alt: string
  width?: number
  height?: number
}) {
  const img = (
    <Image
      src={src}
      alt={alt}
      width={width ?? 1200}
      height={height ?? 720}
      unoptimized
      loading="lazy"
      decoding="async"
      className="block h-auto w-full"
    />
  )
  if (!width) {
    return img
  }
  return (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      className="block cursor-zoom-in no-underline"
      title="Open full size"
    >
      {img}
    </a>
  )
}

function isAnimatedClip(src: string): boolean {
  return /\.(gif|mp4|webm)$/i.test(src)
}

/**
 * A docs figure. Animated `.mp4`/`.gif` clips render via AutoplayClip (static JPG poster +
 * viewport-gated MP4). Sized static images reserve their aspect box to prevent layout shift
 * and open full size in a new tab.
 */
export function ImagePlaceholder({
  caption,
  src,
  alt,
  width,
  height,
  maxWidth
}: {
  caption: string
  src?: string
  alt?: string
  width?: number
  height?: number
  maxWidth?: number
}) {
  if (src) {
    const animated = isAnimatedClip(src)
    return (
      <figure
        className="my-6 overflow-hidden rounded-lg border border-border bg-card"
        style={maxWidth ? { maxWidth } : undefined}
      >
        {animated ? (
          <AutoplayClip src={src} alt={alt ?? caption} fill={false} />
        ) : (
          <ZoomableImage src={src} alt={alt ?? caption} width={width} height={height} />
        )}
        <figcaption className="flex items-start justify-between gap-4 border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
          <span>{caption}</span>
          {width && !animated ? (
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 whitespace-nowrap"
            >
              Full size
            </a>
          ) : null}
        </figcaption>
      </figure>
    )
  }
  return (
    <div className="my-6 rounded-lg border border-dashed border-border bg-card px-4 py-6 text-center font-mono text-xs text-muted-foreground">
      [ image placeholder — {caption} ]
    </div>
  )
}
