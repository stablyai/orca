// Who and what the Larkspur Cycles sample is made of. All of it is invented.

export const SAMPLE_BOT = { id: 'sample-juniper', name: 'Juniper', chatId: 'sample-juniper-home' }
export const SAMPLE_OTHER_BOT = { id: 'sample-basil', name: 'Basil', chatId: 'sample-basil-home' }
export const SAMPLE_FOLDER = '/workspace/larkspur-cycles'
export const SAMPLE_START = Date.parse('2026-03-03T09:00:00Z')

/** Drawn in place of the files the chats name; no request leaves the page. */
export const SAMPLE_PICTURES: Readonly<Record<string, string>> = {
  'route-map.png':
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"><rect width="640" height="420" fill="#eef3ee"/><path d="M0 300c120-60 200 40 330-10s200-90 310-50v180H0z" fill="#cfe0d2"/><path d="M90 320c40-140 150-210 260-190s210 70 190 150-160 70-240 60-130 20-210-20z" fill="none" stroke="#27493b" stroke-width="10"/><circle cx="90" cy="320" r="17" fill="#d98e4a"/></svg>',
  'price-board.png':
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"><rect width="640" height="420" fill="#27493b"/><g fill="#f4efe2" font-family="sans-serif"><text x="48" y="84" font-size="42">Tune-ups</text><text x="48" y="170" font-size="30">Basic</text><text x="520" y="170" font-size="30">$45</text><text x="48" y="240" font-size="30">Full</text><text x="520" y="240" font-size="30">$85</text><text x="48" y="310" font-size="30">Overhaul</text><text x="520" y="310" font-size="30">$160</text></g></svg>',
  'booking-page.png':
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"><rect width="640" height="420" fill="#eef3ee"/><rect width="640" height="64" fill="#27493b"/><rect x="40" y="104" width="300" height="30" rx="6" fill="#27493b"/><g fill="#ffffff"><rect x="40" y="164" width="170" height="190" rx="10"/><rect x="235" y="164" width="170" height="190" rx="10"/><rect x="430" y="164" width="170" height="190" rx="10"/></g><g fill="#d98e4a"><rect x="60" y="310" width="130" height="26" rx="6"/><rect x="255" y="310" width="130" height="26" rx="6"/><rect x="450" y="310" width="130" height="26" rx="6"/></g></svg>'
}
