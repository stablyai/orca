/** One JPEG small enough for the paired frame pipeline, or null if the video has no usable picture. */
export function encodeVideoStill(video: HTMLVideoElement): string | null {
  if (!video.videoWidth || !video.videoHeight) {
    return null
  }
  const canvas = document.createElement('canvas')
  try {
    for (const edge of [1280, 960, 640]) {
      const scale = Math.min(1, edge / Math.max(video.videoWidth, video.videoHeight))
      canvas.width = Math.round(video.videoWidth * scale)
      canvas.height = Math.round(video.videoHeight * scale)
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        break
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      const data = canvas.toDataURL('image/jpeg', 0.75).split(',')[1]
      if (data && data.length <= 512000) {
        return data
      }
    }
    return null
  } finally {
    canvas.width = 0
  }
}
