const backgroundImageUrls = new Map<string, string>()

export function cachedBackgroundImageUrl(path: string): string | undefined {
  return backgroundImageUrls.get(path)
}

export function cacheBackgroundImageUrl(path: string, url: string): void {
  backgroundImageUrls.set(path, url)
}

export function clearBackgroundImageCache(path: string): void {
  backgroundImageUrls.delete(path)
}
