import Link from 'next/link'
import Image from 'next/image'
import { FooterPixelKelp } from './FooterPixelKelp'

const SITE_ORIGIN = 'https://orca.dev'
const currentYear = new Date().getFullYear()

type FooterLink = {
  href: string
  label: string
  internal?: boolean
  external?: boolean
}

const columns: { title: string; links: FooterLink[] }[] = [
  {
    title: 'Product',
    links: [
      { href: `${SITE_ORIGIN}/download`, label: 'Download' },
      { href: `${SITE_ORIGIN}/changelog`, label: 'Changelog' },
      { href: `${SITE_ORIGIN}/plugins`, label: 'Plugins' },
      { href: `${SITE_ORIGIN}/enterprise`, label: 'Enterprise' },
      { href: '/docs', label: 'Docs', internal: true }
    ]
  },
  {
    title: 'Community',
    links: [
      { href: 'https://github.com/stablyai/orca', label: 'GitHub', external: true },
      { href: 'https://discord.gg/fzjDKHxv8Q', label: 'Discord', external: true },
      { href: 'https://x.com/orca_build', label: 'X', external: true }
    ]
  },
  {
    title: 'Company',
    links: [
      { href: 'https://stably.ai', label: 'Stably', external: true },
      { href: `${SITE_ORIGIN}/privacy`, label: 'Privacy' },
      { href: `${SITE_ORIGIN}/terms`, label: 'Terms' }
    ]
  }
]

export function DocsFooter() {
  return (
    <footer className="relative overflow-hidden border-t border-white/[0.06] bg-background">
      <FooterPixelKelp />
      <div className="site-container relative z-10 py-16 md:py-20">
        <div className="grid gap-12 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div>
            <a href={SITE_ORIGIN} className="inline-flex items-center gap-2.5 text-white">
              <Image src="/docs/logo.svg" alt="" width={32} height={20} />
              <span className="text-[15px] font-semibold tracking-[-0.02em]">Orca</span>
            </a>
            <p className="mt-5 max-w-xs text-sm leading-relaxed text-muted-foreground">
              The agent development environment. Free and open source for macOS, Windows, and Linux.
            </p>
          </div>

          {columns.map((column) => (
            <div key={column.title}>
              <h4 className="text-[13px] font-medium text-white">{column.title}</h4>
              <ul className="mt-4 space-y-3">
                {column.links.map((link) => (
                  <li key={link.href}>
                    {link.internal ? (
                      <Link
                        href={link.href}
                        className="text-[13.5px] text-muted-foreground transition-colors hover:text-white"
                      >
                        {link.label}
                      </Link>
                    ) : (
                      <a
                        href={link.href}
                        {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                        className="text-[13.5px] text-muted-foreground transition-colors hover:text-white"
                      >
                        {link.label}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-16 flex flex-col gap-3 border-t border-white/[0.06] pt-8 text-[12.5px] text-muted-foreground md:flex-row md:items-center md:justify-between">
          <p>© {currentYear} Stably AI. All rights reserved.</p>
          <p>Backed by Y Combinator. Built in San Francisco.</p>
        </div>
      </div>
    </footer>
  )
}
