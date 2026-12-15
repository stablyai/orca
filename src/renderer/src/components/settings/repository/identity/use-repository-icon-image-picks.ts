import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { RepoIcon } from '../../../../../../shared/repository/appearance/repo-icon'
import {
  faviconUrlFromWebsite,
  MAX_REPO_ICON_UPLOAD_BYTES
} from '../../../../../../shared/repository/appearance/repo-icon'
import { CLIPBOARD_IMAGE_TOO_LARGE_ERROR } from '../../../../../../shared/clipboard/clipboard-image'
import { blobToBase64, convertImageBlobToPng } from '@/lib/clipboard/images/image-blob-png'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { repoIconPickFailureText } from './repo-icon-pick-failure-text'

const FAVICON_PROBE_TIMEOUT_MS = 10_000

/** Resolves whether the favicon URL loads as an image, so a failed fetch never replaces the current icon. */
function probeImage(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image()
    const timer = window.setTimeout(() => settle(false), FAVICON_PROBE_TIMEOUT_MS)
    function settle(loaded: boolean): void {
      window.clearTimeout(timer)
      image.onload = null
      image.onerror = null
      resolve(loaded)
    }
    image.onload = () => settle(image.naturalWidth > 0)
    image.onerror = () => settle(false)
    image.src = src
  })
}

export type WebsiteFaviconFetchResult = 'applied' | 'invalid' | 'notFound' | 'superseded'

async function pickRepositoryIconImage(
  isCurrent: () => boolean,
  onIcon: (icon: RepoIcon) => void,
  onError: (error: unknown) => void,
  onSettled: () => void,
  onTooLarge: (() => void) | undefined
): Promise<void> {
  try {
    const result = await window.api.shell.pickRepoIconImage()
    if (!result || !isCurrent()) {
      return
    }
    if ('error' in result) {
      if (
        onTooLarge &&
        (result.errorCode === 'sourceTooLarge' || result.errorCode === 'tooLarge')
      ) {
        onTooLarge()
        return
      }
      toast.error(repoIconPickFailureText(result))
      return
    }
    const source = await (await fetch(result.dataUrl)).blob()
    const png = await convertImageBlobToPng(source, { maxEdge: 128 })
    if (png.size > MAX_REPO_ICON_UPLOAD_BYTES) {
      throw new Error('Repo icon image is too large.')
    }
    const dataUrl = `data:image/png;base64,${await blobToBase64(png)}`
    if (isCurrent()) {
      onIcon({ type: 'image', src: dataUrl, source: 'upload', label: result.fileName })
    }
  } catch (error) {
    if (isCurrent()) {
      onError(error)
    }
  } finally {
    if (isCurrent()) {
      onSettled()
    }
  }
}

/** Image-sourced repo icons (uploaded PNG, website favicon), shared by Settings and the project card. */
export function useRepositoryIconImagePicks(
  onSetIcon: (repoIcon: RepoIcon | null) => void,
  options?: {
    /** Takes over the too-large toast, for callers that show the size error inline. */
    onTooLarge?: () => void
  }
): {
  uploadImage: () => Promise<void>
  cancelUpload: () => void
  uploading: boolean
  showUploadSpinner: boolean
  /** Returns whether the URL resolved to a favicon. */
  applyWebsiteFavicon: (website: string) => boolean
  /** Loads the favicon first and applies it only if it loaded and `isCurrent` still holds. */
  fetchWebsiteFavicon: (
    website: string,
    isCurrent: () => boolean
  ) => Promise<WebsiteFaviconFetchResult>
} {
  const t = useTranslate()
  const mountedRef = useMountedRef()

  const uploadRequest = useRef<symbol | null>(null)
  const [uploading, setUploading] = useState(false)
  const [showUploadSpinner, setShowUploadSpinner] = useState(false)

  useEffect(() => {
    if (!uploading) {
      setShowUploadSpinner(false)
      return
    }
    const timer = setTimeout(() => setShowUploadSpinner(true), 200)
    return () => clearTimeout(timer)
  }, [uploading])

  const cancelUpload = (): void => {
    uploadRequest.current = null
    setUploading(false)
  }

  const uploadImage = async (): Promise<void> => {
    if (uploadRequest.current) {
      return
    }
    const request = Symbol()
    uploadRequest.current = request
    setUploading(true)
    return pickRepositoryIconImage(
      () => mountedRef.current && uploadRequest.current === request,
      onSetIcon,
      (error) => {
        if (
          options?.onTooLarge &&
          error instanceof Error &&
          error.message === CLIPBOARD_IMAGE_TOO_LARGE_ERROR
        ) {
          options.onTooLarge()
          return
        }
        toast.error(
          error instanceof Error
            ? error.message === CLIPBOARD_IMAGE_TOO_LARGE_ERROR ||
              error.message.endsWith('Repo icon image must be 10MB or smaller.')
              ? t(
                  'auto.components.settings.RepositoryIconPicker.imageTooLarge',
                  'Image exceeds the 10MB or 32-megapixel limit.'
                )
              : error.message
            : t(
                'auto.components.settings.RepositoryIconPicker.868c5c9b56',
                'Failed to import repo icon'
              )
        )
      },
      cancelUpload,
      options?.onTooLarge
    )
  }

  const setFavicon = (src: string): void => {
    onSetIcon({
      type: 'image',
      src,
      source: 'favicon',
      label: t('auto.components.settings.RepositoryIconPicker.4d039317f4', 'Website favicon')
    })
  }

  const applyWebsiteFavicon = (website: string): boolean => {
    const src = faviconUrlFromWebsite(website)
    if (!src) {
      toast.error(
        t('auto.components.settings.RepositoryIconPicker.acf31559a0', 'Enter a valid website URL.')
      )
      return false
    }
    cancelUpload()
    setFavicon(src)
    return true
  }

  const fetchWebsiteFavicon = async (
    website: string,
    isCurrent: () => boolean
  ): Promise<WebsiteFaviconFetchResult> => {
    const src = faviconUrlFromWebsite(website)
    if (!src) {
      return 'invalid'
    }
    const loaded = await probeImage(src)
    if (!loaded) {
      return 'notFound'
    }
    // A newer pick, reset or fetch made while this one loaded wins over it.
    if (!mountedRef.current || !isCurrent()) {
      return 'superseded'
    }
    cancelUpload()
    setFavicon(src)
    return 'applied'
  }

  return {
    uploadImage,
    cancelUpload,
    uploading,
    showUploadSpinner,
    applyWebsiteFavicon,
    fetchWebsiteFavicon
  }
}
