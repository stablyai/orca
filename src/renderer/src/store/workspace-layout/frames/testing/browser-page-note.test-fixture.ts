import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'

const RECT = { x: 0, y: 0, width: 100, height: 40 }

export function browserPageNote(browserPageId: string, comment: string): BrowserPageAnnotation {
  return {
    id: comment,
    browserPageId,
    comment,
    intent: 'change',
    priority: 'important',
    createdAt: '2026-12-28T09:00:00.000Z',
    payload: {
      page: {
        sanitizedUrl: 'http://localhost/report.html',
        title: 'Report',
        viewportWidth: 1200,
        viewportHeight: 800,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        capturedAt: '2026-12-28T09:00:00.000Z'
      },
      target: {
        tagName: 'div',
        selector: '#summary',
        textSnippet: 'Summary',
        htmlSnippet: '<div id="summary">Summary</div>',
        attributes: {},
        accessibility: {
          role: null,
          accessibleName: null,
          ariaLabel: null,
          ariaLabelledBy: null
        },
        rectViewport: RECT,
        rectPage: RECT,
        computedStyles: {
          display: 'block',
          position: 'static',
          width: '100px',
          height: '40px',
          margin: '0px',
          padding: '0px',
          color: 'black',
          backgroundColor: 'white',
          border: 'none',
          borderRadius: '0px',
          fontFamily: 'sans-serif',
          fontSize: '14px',
          fontWeight: '400',
          lineHeight: '20px',
          textAlign: 'left',
          zIndex: 'auto'
        }
      },
      nearbyText: [],
      ancestorPath: [],
      screenshot: null
    }
  }
}
