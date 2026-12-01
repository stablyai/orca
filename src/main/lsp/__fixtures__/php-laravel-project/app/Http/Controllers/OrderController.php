<?php

namespace App\Http\Controllers;

use App\Models\Order;
use App\Services\OrderTotals;

class OrderController extends Controller
{
    public function __construct(private OrderTotals $totals)
    {
    }

    public function index(): mixed
    {
        $orders = Order::query()->paid()->get();

        return view('orders.index', [
            'title' => __('messages.orders.title'),
            'shop' => config('app.name'),
            'total' => $this->totals->format(1250),
        ]);
    }

    public function show(Order $order): mixed
    {
        return redirect()->route('orders.index', ['from' => $order->customer_name]);
    }

    public function fresh(): OrderTotals
    {
        return new OrderTotals();
    }
}
