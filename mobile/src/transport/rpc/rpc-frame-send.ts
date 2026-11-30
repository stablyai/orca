// How a direct request frame left the client. Only 'sent' counts as written; 'attempted' may have
// put bytes on the socket before it threw, so it stays delivery-unknown rather than not-sent.
export type FrameSend = 'sent' | 'not-admitted' | 'attempted'
