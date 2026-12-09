import Link from 'next/link'
import Image from 'next/image'
import { FooterPixelKelp } from './FooterPixelKelp'
import siteChrome from './site-chrome.json'

// Chrome links, copy, and pixel kelp config are shared via `./site-chrome.json`
// with `stablyai/orca-marketing-website/src/components/layout/site-chrome.json`.
const SITE_ORIGIN = siteChrome.brand.siteOrigin
const currentYear = new Date().getFullYear()

type ChromeFooterLink = {
  label: string
  path?: string
  href?: string
  external?: boolean
}

type ChromeFooterColumn = {
  title: string
  links: readonly ChromeFooterLink[]
}

const footerColumns: readonly ChromeFooterColumn[] = siteChrome.footer.columns

export function DocsFooter() {
  return (
    <footer className="relative overflow-hidden border-t border-white/[0.06] bg-background">
      {siteChrome.footer.pixelKelp.enabled && <FooterPixelKelp />}
      <div className="site-container relative z-10 py-16 md:py-20">
        <div className="grid gap-12 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div>
            <a href={SITE_ORIGIN} className="inline-flex items-center gap-2.5 text-white">
              <Image src="/docs/logo.svg" alt="" width={32} height={20} />
              <span className="text-[15px] font-semibold tracking-[-0.02em]">
                {siteChrome.brand.name}
              </span>
            </a>
            <p className="mt-5 max-w-xs text-sm leading-relaxed text-muted-foreground">
              {siteChrome.footer.tagline}
            </p>
          </div>

          {footerColumns.map((column) => (
            <div key={column.title}>
              <h4 className="text-[13px] font-medium text-white">{column.title}</h4>
              <ul className="mt-4 space-y-3">
                {column.links.map((link) => {
                  const isInternalDocs = link.path === '/docs'
                  const href = link.href ?? `${SITE_ORIGIN}${link.path ?? ''}`
                  return (
                    <li key={link.label}>
                      {isInternalDocs ? (
                        <Link
                          href="/docs"
                          className="text-[13.5px] text-muted-foreground transition-colors hover:text-white"
                        >
                          {link.label}
                        </Link>
                      ) : (
                        <a
                          href={href}
                          {...(link.external
                            ? { target: '_blank', rel: 'noopener noreferrer' }
                            : {})}
                          className="text-[13.5px] text-muted-foreground transition-colors hover:text-white"
                        >
                          {link.label}
                        </a>
                      )}
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-16 flex flex-col gap-3 border-t border-white/[0.06] pt-8 text-[12.5px] text-muted-foreground md:flex-row md:items-center md:justify-between">
          <p>
            © {currentYear} {siteChrome.footer.copyrightOwner}. All rights reserved.
          </p>
          <p>{siteChrome.footer.subline}</p>
        </div>
      </div>
    </footer>
  )
}
