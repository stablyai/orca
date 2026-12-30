package main

import "C"

import (
	"context"
	"encoding/json"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/tsnet"
	"tailscale.com/types/logger"
)

func main() {}

type node struct {
	server       *tsnet.Server
	client       *local.Client
	ctx          context.Context
	cancel       context.CancelFunc
	loginStarted bool
}

var (
	lifecycle sync.Mutex
	active    atomic.Pointer[node]
)

type snapshot struct {
	State string `json:"state"`
	IP    string `json:"ip,omitempty"`
	Login string `json:"login,omitempty"`
}

//export OrcaTailnet
func OrcaTailnet(operation, value *C.char) *C.char {
	op, arg := C.GoString(operation), C.GoString(value)
	if op == "route" {
		return C.CString(socketURL(arg))
	}
	result, _ := json.Marshal(update(op, arg))
	return C.CString(string(result))
}

func update(op, dir string) snapshot {
	lifecycle.Lock()
	defer lifecycle.Unlock()

	failed := snapshot{State: "error"}
	n := active.Load()
	// Both platforms persist this marker before dispatching the asynchronous logout.
	marker := dir + ".forget"
	if op == "stop" || op == "forget" {
		if n != nil {
			active.Store(nil)
			n.cancel()
			if op == "forget" {
				ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
				defer cancel()
				_ = n.client.Logout(ctx)
			}
			n.server.Close()
		}
		if op == "forget" {
			if os.RemoveAll(dir) != nil {
				return failed
			}
			if err := os.Remove(marker); err != nil && !os.IsNotExist(err) {
				return failed
			}
		}
		return snapshot{State: "off"}
	}

	if n == nil {
		if _, err := os.Stat(marker); !os.IsNotExist(err) {
			return failed
		}
		server := &tsnet.Server{Dir: dir, Hostname: "orca-mobile", UserLogf: logger.Discard}
		client, err := server.LocalClient()
		if err != nil {
			server.Close()
			return failed
		}
		ctx, cancel := context.WithCancel(context.Background())
		n = &node{server: server, client: client, ctx: ctx, cancel: cancel}
		active.Store(n)
	} else if op == "resume" {
		n.server.Sys().NetMon.Get().InjectEvent()
	}

	ctx, cancel := context.WithTimeout(n.ctx, 3*time.Second)
	defer cancel()
	status, err := n.client.StatusWithoutPeers(ctx)
	if err != nil {
		return failed
	}
	switch status.BackendState {
	case "Running":
		n.loginStarted = false
		if len(status.TailscaleIPs) > 0 {
			return snapshot{State: "connected", IP: status.TailscaleIPs[0].String()}
		}
	case "NeedsMachineAuth":
		return snapshot{State: "approval"}
	case "NeedsLogin":
		// Calling StartLoginInteractive on every poll cancels the in-flight registration.
		if op == "login" && status.AuthURL == "" && !n.loginStarted {
			if err := n.client.StartLoginInteractive(ctx); err != nil {
				return failed
			}
			n.loginStarted = true
		}
		result := snapshot{State: "login"}
		if op == "login" {
			result.Login = status.AuthURL
		}
		return result
	case "Stopped":
		return failed
	}
	return snapshot{State: "connecting"}
}
