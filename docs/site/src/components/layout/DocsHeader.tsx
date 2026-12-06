import Link from 'next/link'
import Image from 'next/image'
import { Blocks, Download } from 'lucide-react'
import { DiscordIcon, GithubIcon, XIcon } from '@/components/icons/BrandIcons'
import { DocsMobileSiteMenu } from '@/components/layout/DocsMobileSiteMenu'
import { cn } from '@/lib/class-names'
import pluginsLinkStyles from './plugins-link.module.css'

const SITE_ORIGIN = 'https://orca.dev'

async function getGithubStars(): Promise<number | undefined> {
  try {
    const response = await fetch('https://api.github.com/repos/stablyai/orca', {
      headers: { Accept: 'application/vnd.github+json' },
      next: { revalidate: 3600 }
    })
    if (!response.ok) {
      return undefined
    }
    const payload = (await response.json()) as { stargazers_count?: unknown }
    return typeof payload.stargazers_count === 'number' ? payload.stargazers_count : undefined
  } catch {
    return undefined
  }
}

function formatStars(stars: number): string {
  return stars >= 1000 ? `${Number.parseFloat((stars / 1000).toFixed(1))}k` : String(stars)
}

export async function DocsHeader() {
  const stars = await getGithubStars()
  const formattedStars = stars === undefined ? undefined : formatStars(stars)

  return (
    <header className="fixed inset-x-0 top-0 z-50">
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 border-b border-white/[0.06] bg-background/80 backdrop-blur-xl transition-opacity duration-300 ease-out"
      />
      <div className="site-container flex h-16 items-center justify-between gap-4">
        <div className="flex items-center gap-8">
          <a
            href={SITE_ORIGIN}
            className="flex items-center gap-2.5 text-white transition-opacity hover:opacity-80"
          >
            <Image src="/docs/logo.svg" alt="" width={32} height={20} priority />
            <span className="text-[15px] font-semibold tracking-[-0.02em]">Orca</span>
          </a>

          <nav className="hidden items-center gap-1 sm:flex" aria-label="Primary">
            <a
              href={`${SITE_ORIGIN}/bots`}
              className="hidden h-8 items-center px-2.5 text-[13.5px] font-medium tracking-[-0.005em] text-white/65 transition-colors hover:text-white md:inline-flex"
            >
              Bots
            </a>
            <Link
              href="/docs"
              aria-current="page"
              className="hidden h-8 items-center px-2.5 text-[13.5px] font-medium tracking-[-0.005em] text-white transition-colors sm:inline-flex"
            >
              Docs
            </Link>
            <a
              href={`${SITE_ORIGIN}/changelog`}
              className="hidden h-8 items-center px-2.5 text-[13.5px] font-medium tracking-[-0.005em] text-white/65 transition-colors hover:text-white sm:inline-flex"
            >
              Changelog
            </a>
            <a
              href={`${SITE_ORIGIN}/enterprise`}
              className="hidden h-8 items-center px-2.5 text-[13.5px] font-medium tracking-[-0.005em] text-white/65 transition-colors hover:text-white lg:inline-flex"
            >
              Enterprise
            </a>
          </nav>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="hidden items-center gap-0.5 sm:flex">
            <a
              href="https://discord.gg/fzjDKHxv8Q"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Join the Orca Discord"
              className="flex size-8 items-center justify-center rounded-md text-white/60 transition-colors hover:bg-white/[0.05] hover:text-white"
            >
              <DiscordIcon className="size-4" />
            </a>
            <a
              href="https://x.com/orca_build"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Follow Orca on X"
              className="flex size-8 items-center justify-center rounded-md text-white/60 transition-colors hover:bg-white/[0.05] hover:text-white"
            >
              <XIcon className="size-3.5" />
            </a>
            <a
              href="https://github.com/stablyai/orca"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-white/90 transition-colors hover:bg-white/[0.05] hover:text-white"
            >
              <GithubIcon className="size-3.5" />
              {formattedStars ? (
                <span className="tabular-nums">{formattedStars}</span>
              ) : (
                <span>GitHub</span>
              )}
            </a>
          </div>

          <a
            href={`${SITE_ORIGIN}/plugins`}
            className={cn(
              pluginsLinkStyles.link,
              'hidden h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-white/[0.04] px-3 text-[13px] font-medium tracking-[-0.005em] text-white/85 outline-none transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 sm:inline-flex'
            )}
          >
            <Blocks className="size-3.5 shrink-0" aria-hidden="true" />
            Plugins
          </a>

          <a
            href={`${SITE_ORIGIN}/download`}
            className="hidden h-8 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md bg-primary px-3.5 text-[13px] font-medium tracking-[-0.005em] text-primary-foreground transition-colors hover:bg-white/90 sm:inline-flex"
          >
            <Download className="size-4 shrink-0" aria-hidden="true" />
            Download
          </a>

          <DocsMobileSiteMenu formattedStars={formattedStars} />
        </div>
      </div>
    </header>
  )
}
