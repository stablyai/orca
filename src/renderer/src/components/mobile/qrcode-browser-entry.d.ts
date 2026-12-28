declare module 'qrcode/lib/browser' {
  import type { toDataURL } from 'qrcode'
  const QRCodeBrowser: { toDataURL: typeof toDataURL }
  export default QRCodeBrowser
}
