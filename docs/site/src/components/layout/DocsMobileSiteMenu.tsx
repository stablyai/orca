'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { Blocks, ChevronRight, Download, Menu, X } from 'lucide-react'
import { DiscordIcon, GithubIcon, XIcon } from '@/components/icons/BrandIcons'
import { cn } from '@/lib/class-names'
import pluginsLinkStyles from './plugins-link.module.css'

const SITE_ORIGIN = 'https://orca.dev'
const GITHUB_URL = 'https://github.com/stablyai/orca'

const primaryLinks = [
  { href: `${SITE_ORIGIN}/bots`, label: 'Bots', internal: false },
  { href: '/docs', label: 'Docs', internal: true },
  { href: `${SITE_ORIGIN}/changelog`, label: 'Changelog', internal: false },
  { href: `${SITE_ORIGIN}/enterprise`, label: 'Enterprise', internal: false }
] as const

const socials = [
  { href: 'https://discord.gg/fzjDKHxv8Q', label: 'Discord', Icon: DiscordIcon },
  { href: 'https://x.com/orca_build', label: 'Follow on X', Icon: XIcon },
  { href: GITHUB_URL, label: 'Star on GitHub', Icon: GithubIcon }
] as const

export function DocsMobileSiteMenu({ formattedStars }: { formattedStars?: string }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)

  useEffect(() => {
    if (!open) {
      return
    }
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prev
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <>
      <button
        type="button"
        aria-label={open ? 'Close site menu' : 'Open site menu'}
        aria-expanded={open}
        aria-controls="mobile-site-menu"
        onClick={() => setOpen((prev) => !prev)}
        className="relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/[0.1] text-white/80 transition-colors after:absolute after:-inset-1.5 hover:border-white/20 hover:text-white sm:hidden"
      >
        {open ? (
          <X className="size-4" aria-hidden="true" />
        ) : (
          <Menu className="size-4" aria-hidden="true" />
        )}
      </button>

      {open
        ? createPortal(
            <>
              <button
                type="button"
                aria-label="Close site menu"
                className="fixed inset-0 z-[60] bg-black/70 sm:hidden"
                onClick={close}
              />
              <nav
                id="mobile-site-menu"
                aria-label="Site"
                className="fixed inset-y-0 right-0 z-[70] flex w-[min(100vw-2.5rem,20rem)] flex-col border-s border-white/[0.08] bg-background shadow-2xl sm:hidden"
              >
                <div className="flex items-center justify-between border-b border-white/[0.08] py-1.5 pe-1.5 ps-4">
                  <span className="text-[13px] font-semibold tracking-wide text-white/90">
                    Menu
                  </span>
                  <button
                    type="button"
                    aria-label="Close site menu"
                    onClick={close}
                    className="inline-flex size-11 cursor-pointer items-center justify-center rounded-lg text-white/75 transition-colors hover:bg-white/[0.08] hover:text-white"
                  >
                    <X className="size-5" aria-hidden="true" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto px-3 py-4">
                  <div className="grid grid-cols-2 gap-2 px-1">
                    <a
                      href={`${SITE_ORIGIN}/plugins`}
                      onClick={close}
                      className={cn(
                        pluginsLinkStyles.link,
                        'inline-flex h-11 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-white/[0.04] px-3 text-[14px] font-medium tracking-[-0.005em] text-white/85 transition-colors hover:bg-white/[0.07] hover:text-white'
                      )}
                    >
                      <Blocks className="size-3.5 shrink-0" aria-hidden="true" />
                      Plugins
                    </a>
                    <a
                      href={`${SITE_ORIGIN}/download`}
                      onClick={close}
                      className="inline-flex h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-md bg-primary px-3 text-[14px] font-medium tracking-[-0.005em] text-primary-foreground transition-colors hover:bg-white/90"
                    >
                      <Download className="size-4 shrink-0" aria-hidden="true" />
                      Download
                    </a>
                  </div>

                  <ul className="mt-4 space-y-0.5">
                    {primaryLinks.map(({ href, label, internal }) => (
                      <li key={href}>
                        {internal ? (
                          <Link
                            href={href}
                            aria-current="page"
                            onClick={close}
                            className="flex min-h-12 items-center justify-between rounded-lg bg-white/[0.08] px-3 text-[15px] font-medium text-white"
                          >
                            {label}
                            <ChevronRight className="size-4 text-white/30" aria-hidden="true" />
                          </Link>
                        ) : (
                          <a
                            href={href}
                            onClick={close}
                            className="flex min-h-12 items-center justify-between rounded-lg px-3 text-[15px] font-medium text-white/80 transition-colors hover:bg-white/[0.05] hover:text-white"
                          >
                            {label}
                            <ChevronRight className="size-4 text-white/30" aria-hidden="true" />
                          </a>
                        )}
                      </li>
                    ))}
                  </ul>

                  <div className="my-3 h-px bg-white/[0.08]" />

                  <ul className="space-y-0.5">
                    {socials.map(({ href, label, Icon }) => (
                      <li key={href}>
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={close}
                          className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-[14px] text-white/70 transition-colors hover:bg-white/[0.05] hover:text-white"
                        >
                          <Icon className="size-4 shrink-0" />
                          {label}
                          {href === GITHUB_URL && formattedStars ? (
                            <span className="ms-auto text-[12px] tabular-nums text-white/60">
                              {formattedStars}
                            </span>
                          ) : null}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              </nav>
            </>,
            document.body
          )
        : null}
    </>
  )
}
