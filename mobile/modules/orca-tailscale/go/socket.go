package main

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"tailscale.com/net/tsaddr"
)

// Give RN's WebSocket implementation a single-use upgrade, never a general proxy.
// Only the random ticket crosses loopback. The real endpoint stays inside Orca.
func socketURL(endpoint string) string {
	target, err := url.Parse(endpoint)
	if err != nil || target.User != nil || target.Hostname() == "" || target.Fragment != "" {
		return ""
	}
	switch target.Scheme {
	case "ws":
		target.Scheme = "http"
	case "wss":
		target.Scheme = "https"
	default:
		return ""
	}

	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return ""
	}
	ticket := "/" + rand.Text()
	addr := ln.Addr().String()
	var used atomic.Bool
	expiry := time.AfterFunc(12*time.Second, func() {
		used.Store(true)
		ln.Close()
	})
	n := active.Load()
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != addr || r.Method != "GET" || r.RequestURI != ticket ||
			!strings.EqualFold(r.Header.Get("Upgrade"), "websocket") ||
			r.Header.Get("Sec-WebSocket-Key") == "" || r.ContentLength != 0 ||
			!used.CompareAndSwap(false, true) {
			w.Header().Set("Connection", "close")
			http.NotFound(w, r)
			return
		}
		expiry.Stop()
		ln.Close()
		if n == nil || n.ctx.Err() != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		n.proxySocket(w, r, target)
	})
	srv := &http.Server{
		Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout: 5 * time.Second, MaxHeaderBytes: 8192,
	}
	go srv.Serve(ln)
	return "ws://" + addr + ticket
}

func (n *node) proxySocket(w http.ResponseWriter, r *http.Request, target *url.URL) {
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(n.ctx, cancel)
	defer stop()
	// Bound the upgrade, not the session that follows it.
	deadline := time.AfterFunc(11*time.Second, cancel)
	defer deadline.Stop()
	proxy := httputil.ReverseProxy{
		ErrorLog: log.New(io.Discard, "", 0),
		Rewrite: func(p *httputil.ProxyRequest) {
			p.Out.URL = target
			p.Out.Host = target.Host
			p.Out.Header = http.Header{"Connection": {"Upgrade"}, "Upgrade": {"websocket"}}
			for _, key := range []string{"Sec-WebSocket-Key", "Sec-WebSocket-Version", "Sec-WebSocket-Extensions"} {
				if value := p.In.Header.Get(key); value != "" {
					p.Out.Header.Set(key, value)
				}
			}
		},
		Transport: &http.Transport{
			DialContext:            n.dialPeer,
			TLSHandshakeTimeout:    8 * time.Second,
			MaxResponseHeaderBytes: 16384,
		},
		ModifyResponse: func(resp *http.Response) error {
			if resp.StatusCode != http.StatusSwitchingProtocols {
				return errors.New("expected a WebSocket upgrade")
			}
			deadline.Stop()
			resp.Header.Del("Set-Cookie")
			return nil
		},
	}
	proxy.ServeHTTP(w, r.WithContext(ctx))
}

func (n *node) dialPeer(ctx context.Context, _, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	number, err := strconv.ParseUint(port, 10, 16)
	if err != nil || number == 0 {
		return nil, errors.New("invalid port")
	}
	status, err := n.client.Status(ctx)
	if err != nil {
		return nil, err
	}
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	literal, _ := netip.ParseAddr(host)
	for _, peer := range status.Peer {
		matchName := strings.HasSuffix(host, ".ts.net") &&
			strings.EqualFold(host, strings.TrimSuffix(peer.DNSName, "."))
		for _, ip := range peer.TailscaleIPs {
			if tsaddr.IsTailscaleIP(ip) && (literal == ip || matchName) {
				// Server.Dial can fall back to the OS when a route disappears.
				return n.server.Sys().Dialer.Get().NetstackDialTCP(ctx, netip.AddrPortFrom(ip, uint16(number)))
			}
		}
	}
	return nil, errors.New("unknown tailnet peer")
}
